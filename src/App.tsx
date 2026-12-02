import { useEffect, useRef } from 'react'

type Node = {
  x: number
  y: number
  radius: number
  phase: number
  speed: number
}

type Camera = {
  x: number
  y: number
  zoom: number
}

function worldToScreen(x: number, y: number, camera: Camera, width: number, height: number) {
  return {
    x: (x - camera.x) * camera.zoom + width / 2,
    y: (y - camera.y) * camera.zoom + height / 2,
  }
}

function screenToWorld(x: number, y: number, camera: Camera, width: number, height: number) {
  return {
    x: (x - width / 2) / camera.zoom + camera.x,
    y: (y - height / 2) / camera.zoom + camera.y,
  }
}

const nodes: Node[] = [
  { x: 180, y: 350, radius: 2.1, phase: 0.2, speed: 0.7 },
  { x: 300, y: 570, radius: 2.8, phase: 1.8, speed: 0.8 },
  { x: 370, y: 270, radius: 1.7, phase: 3.1, speed: 0.65 },
  { x: 480, y: 450, radius: 3.5, phase: 0.9, speed: 0.6 },
  { x: 550, y: 720, radius: 1.8, phase: 2.3, speed: 0.75 },
  { x: 640, y: 250, radius: 2.3, phase: 4.1, speed: 0.7 },
  { x: 700, y: 540, radius: 2.6, phase: 5.2, speed: 0.65 },
  { x: 830, y: 370, radius: 1.6, phase: 3.7, speed: 0.8 },
  { x: 800, y: 730, radius: 1.8, phase: 1.4, speed: 0.7 },
]

const connections = [
  [0, 1], [0, 2], [1, 2], [1, 3], [1, 4], [2, 3],
  [2, 5], [3, 4], [3, 5], [3, 6], [4, 6], [4, 8],
  [5, 6], [5, 7], [6, 7], [6, 8],
]

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cameraRef = useRef<Camera>({ x: 505, y: 490, zoom: 1 })

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    let width = 0
    let height = 0
    let frame = 0
    let drag: { pointerId: number; x: number; y: number } | null = null

    function endDrag(event: PointerEvent) {
      if (!canvas || drag?.pointerId !== event.pointerId) return
      drag = null
      canvas.style.cursor = 'grab'
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    }

    function startDrag(event: PointerEvent) {
      if (!canvas || event.pointerType !== 'mouse' || event.button !== 0 || drag) return
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
      canvas.setPointerCapture(event.pointerId)
      canvas.style.cursor = 'grabbing'
    }

    function moveDrag(event: PointerEvent) {
      if (!drag || drag.pointerId !== event.pointerId) return
      if (!(event.buttons & 1)) {
        endDrag(event)
        return
      }
      const camera = cameraRef.current
      camera.x -= (event.clientX - drag.x) / camera.zoom
      camera.y -= (event.clientY - drag.y) / camera.zoom
      drag.x = event.clientX
      drag.y = event.clientY
    }

    function zoomAtCursor(event: WheelEvent) {
      if (!canvas) return
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const x = (event.clientX - rect.left) * width / rect.width
      const y = (event.clientY - rect.top) * height / rect.height
      const camera = cameraRef.current
      const before = screenToWorld(x, y, camera, width, height)
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1)
      camera.zoom = Math.max(0.1, Math.min(8, camera.zoom * Math.exp(-delta * 0.001)))
      const after = screenToWorld(x, y, camera, width, height)
      camera.x += before.x - after.x
      camera.y += before.y - after.y
    }

    function resize() {
      if (!canvas || !context) return
      width = window.innerWidth
      height = window.innerHeight
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    function draw(time: number) {
      if (!context) return
      context.clearRect(0, 0, width, height)

      const seconds = time * 0.001
      const camera = cameraRef.current
      const drift = 15
      const positions = nodes.map((node) => worldToScreen(
        node.x + Math.sin(seconds * node.speed + node.phase) * drift,
        node.y + Math.cos(seconds * node.speed * 0.8 + node.phase) * drift,
        camera, width, height,
      ))

      context.lineWidth = 1
      context.strokeStyle = 'rgba(145, 192, 207, 0.13)'
      connections.forEach(([from, to]) => {
        context.beginPath()
        context.moveTo(positions[from].x, positions[from].y)
        context.lineTo(positions[to].x, positions[to].y)
        context.stroke()
      })

      nodes.forEach((node, index) => {
        const { x, y } = positions[index]
        const radius = node.radius * camera.zoom
        const glow = context.createRadialGradient(x, y, 0, x, y, radius * 9)
        glow.addColorStop(0, 'rgba(174, 231, 235, 0.22)')
        glow.addColorStop(1, 'rgba(130, 198, 211, 0)')
        context.fillStyle = glow
        context.beginPath()
        context.arc(x, y, radius * 9, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = 'rgba(201, 241, 241, 0.9)'
        context.beginPath()
        context.arc(x, y, radius, 0, Math.PI * 2)
        context.fill()
      })

      frame = window.requestAnimationFrame(draw)
    }

    resize()
    canvas.addEventListener('pointerdown', startDrag)
    canvas.addEventListener('pointermove', moveDrag)
    canvas.addEventListener('pointerup', endDrag)
    canvas.addEventListener('pointercancel', endDrag)
    canvas.addEventListener('lostpointercapture', endDrag)
    canvas.addEventListener('wheel', zoomAtCursor, { passive: false })
    window.addEventListener('resize', resize)
    frame = window.requestAnimationFrame(draw)
    return () => {
      canvas.removeEventListener('pointerdown', startDrag)
      canvas.removeEventListener('pointermove', moveDrag)
      canvas.removeEventListener('pointerup', endDrag)
      canvas.removeEventListener('pointercancel', endDrag)
      canvas.removeEventListener('lostpointercapture', endDrag)
      canvas.removeEventListener('wheel', zoomAtCursor)
      if (drag && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId)
      canvas.style.cursor = ''
      window.removeEventListener('resize', resize)
      window.cancelAnimationFrame(frame)
    }
  }, [])

  return <canvas ref={canvasRef} aria-label="An animated constellation of connected nodes" />
}
