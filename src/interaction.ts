import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM, screenToWorld } from './camera'
import { nodeScreenRadius } from './graphView'
import type { Camera, Point } from './camera'
import type { Graph } from './graph'
import type { Simulation } from './simulation'

export type ScreenPositions = Map<string, Point>

export type Viewport = { width: number; height: number }

export type InteractionOptions = {
  canvas: HTMLCanvasElement
  graph: Graph | (() => Graph)
  camera: Camera
  viewport: Viewport
  simulation: Simulation
  onSelect: (id: string | null) => void
}

export type Interaction = {
  updateFrame: (positions: ScreenPositions, zoom: number) => string | null
  dispose: () => void
}

export function createInteraction({ canvas, graph, camera, viewport, simulation, onSelect }: InteractionOptions): Interaction {
  let drag: { pointerId: number; x: number; y: number; startX: number; startY: number; moved: boolean; nodeId: string | null; offsetX: number; offsetY: number } | null = null
  let pointer: { x: number; y: number } | null = null
  let hovered: string | null = null
  let positions: ScreenPositions = new Map()
  let renderedZoom = 1

  function hitTest(point: { x: number; y: number }) {
    let closest: string | null = null
    let closestDistance = Infinity
    const currentGraph = typeof graph === 'function' ? graph() : graph
    currentGraph.nodes.forEach((node) => {
      const position = positions.get(node.id)
      if (!position) return
      const distance = Math.hypot(point.x - position.x, point.y - position.y)
      if (distance <= Math.max(12, nodeScreenRadius(node.visual.radius, renderedZoom)) && distance < closestDistance) {
        closestDistance = distance
        closest = node.id
      }
    })
    return closest
  }

  function clearPointer() {
    pointer = null
    hovered = null
    if (canvas && !drag) canvas.style.cursor = 'grab'
  }

  function endDrag(event: PointerEvent) {
    const { width, height } = viewport
    if (!canvas || drag?.pointerId !== event.pointerId) return
    if (event.type === 'pointerup' && event.button === 0 && !drag.moved &&
        Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 5) {
      const rect = canvas.getBoundingClientRect()
      if (event.clientX >= rect.left && event.clientX < rect.right &&
          event.clientY >= rect.top && event.clientY < rect.bottom) {
        onSelect(hitTest({
          x: (event.clientX - rect.left) * width / rect.width,
          y: (event.clientY - rect.top) * height / rect.height,
        }))
      }
    }
    if (drag.nodeId && drag.moved) simulation.release(drag.nodeId)
    drag = null
    canvas.style.cursor = 'grab'
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
  }

  function startDrag(event: PointerEvent) {
    if (!canvas || event.pointerType !== 'mouse' || event.button !== 0 || drag) return
    const rect = canvas.getBoundingClientRect()
    const x = (event.clientX - rect.left) * viewport.width / rect.width
    const y = (event.clientY - rect.top) * viewport.height / rect.height
    const nodeId = hitTest({ x, y })
    const position = nodeId === null ? undefined : positions.get(nodeId)
    const world = screenToWorld(x, y, camera, viewport.width, viewport.height)
    const nodeWorld = position && screenToWorld(position.x, position.y, camera, viewport.width, viewport.height)
    drag = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      startX: event.clientX, startY: event.clientY, moved: false, nodeId,
      offsetX: nodeWorld ? nodeWorld.x - world.x : 0,
      offsetY: nodeWorld ? nodeWorld.y - world.y : 0,
    }
    hovered = null
    canvas.setPointerCapture(event.pointerId)
    canvas.style.cursor = 'grabbing'
  }

  function moveDrag(event: PointerEvent) {
    const { width, height } = viewport
    if (!canvas || event.pointerType !== 'mouse') return
    const rect = canvas.getBoundingClientRect()
    if (event.clientX >= rect.left && event.clientX < rect.right &&
        event.clientY >= rect.top && event.clientY < rect.bottom) {
      pointer = {
        x: (event.clientX - rect.left) * width / rect.width,
        y: (event.clientY - rect.top) * height / rect.height,
      }
    } else {
      clearPointer()
    }
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!(event.buttons & 1)) {
      endDrag(event)
      return
    }
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 5) return
    drag.moved = true
    if (drag.nodeId) {
      const x = (event.clientX - rect.left) * width / rect.width
      const y = (event.clientY - rect.top) * height / rect.height
      const world = screenToWorld(x, y, camera, width, height)
      simulation.pin(drag.nodeId, world.x + drag.offsetX, world.y + drag.offsetY)
    } else {
      camera.x -= (event.clientX - drag.x) / camera.zoom
      camera.y -= (event.clientY - drag.y) / camera.zoom
    }
    drag.x = event.clientX
    drag.y = event.clientY
  }

  function zoomAtCursor(event: WheelEvent) {
    const { width, height } = viewport
    if (!canvas) return
    event.preventDefault()
    const rect = canvas.getBoundingClientRect()
    const x = (event.clientX - rect.left) * width / rect.width
    const y = (event.clientY - rect.top) * height / rect.height
    const before = screenToWorld(x, y, camera, width, height)
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1)
    // A very large fitted graph may start below the manual minimum; zoom in smoothly from there.
    camera.zoom = Math.max(Math.min(MIN_CAMERA_ZOOM, camera.zoom), Math.min(MAX_CAMERA_ZOOM, camera.zoom * Math.exp(-delta * 0.001)))
    const after = screenToWorld(x, y, camera, width, height)
    camera.x += before.x - after.x
    camera.y += before.y - after.y
  }

  canvas.addEventListener('pointerdown', startDrag)
  canvas.addEventListener('pointermove', moveDrag)
  canvas.addEventListener('pointerenter', moveDrag)
  canvas.addEventListener('pointerleave', clearPointer)
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)
  canvas.addEventListener('lostpointercapture', endDrag)
  canvas.addEventListener('wheel', zoomAtCursor, { passive: false })

  return {
    updateFrame(nextPositions, zoom) {
      positions = nextPositions
      renderedZoom = zoom
      hovered = pointer && !drag ? hitTest(pointer) : null
      canvas.style.cursor = drag ? 'grabbing' : hovered !== null ? 'pointer' : 'grab'
      return hovered
    },
    dispose() {
      canvas.removeEventListener('pointerdown', startDrag)
      canvas.removeEventListener('pointermove', moveDrag)
      canvas.removeEventListener('pointerenter', moveDrag)
      canvas.removeEventListener('pointerleave', clearPointer)
      canvas.removeEventListener('pointerup', endDrag)
      canvas.removeEventListener('pointercancel', endDrag)
      canvas.removeEventListener('lostpointercapture', endDrag)
      canvas.removeEventListener('wheel', zoomAtCursor)
      if (drag?.nodeId && drag.moved) simulation.release(drag.nodeId)
      if (drag && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId)
      canvas.style.cursor = ''
    },
  }
}
