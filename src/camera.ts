export type Point = { x: number; y: number }

export type Camera = {
  x: number
  y: number
  zoom: number
}

export function worldToScreen(x: number, y: number, camera: Camera, width: number, height: number) {
  return {
    x: (x - camera.x) * camera.zoom + width / 2,
    y: (y - camera.y) * camera.zoom + height / 2,
  }
}

export function screenToWorld(x: number, y: number, camera: Camera, width: number, height: number) {
  return {
    x: (x - width / 2) / camera.zoom + camera.x,
    y: (y - height / 2) / camera.zoom + camera.y,
  }
}

