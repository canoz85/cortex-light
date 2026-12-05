export type Point = { x: number; y: number }

export type Camera = {
  x: number
  y: number
  zoom: number
}

export const MIN_CAMERA_ZOOM = 0.1
export const MAX_CAMERA_ZOOM = 8

export type Insets = { top: number; right: number; bottom: number; left: number }

// Fit current world positions into the usable screen rectangle without moving particles.
// A null result leaves the existing camera unchanged for empty or unmeasured views.
export function fitCameraToPoints(
  points: readonly Point[],
  viewport: { width: number; height: number },
  padding: number | Insets = 64,
): Camera | null {
  const { width, height } = viewport
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const valid = points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))
  if (!valid.length) return null
  const requested = typeof padding === 'number' ? { top: padding, right: padding, bottom: padding, left: padding } : padding
  if (Object.values(requested).some((value) => !Number.isFinite(value) || value < 0)) throw new RangeError('Invalid camera padding')
  // Proportionally shrink excessive insets so small viewports still have usable space.
  const horizontal = Math.min(1, width * 0.9 / Math.max(1, requested.left + requested.right))
  const vertical = Math.min(1, height * 0.9 / Math.max(1, requested.top + requested.bottom))
  const left = requested.left * horizontal, right = requested.right * horizontal
  const top = requested.top * vertical, bottom = requested.bottom * vertical
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const { x, y } of valid) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  // Cap fitting at natural scale, including single nodes and coincident positions.
  const zoom = Math.min(1, (width - left - right) / Math.max(1, maxX - minX),
    (height - top - bottom) / Math.max(1, maxY - minY))
  return { x: minX / 2 + maxX / 2 - (left - right) / (2 * zoom),
    y: minY / 2 + maxY / 2 - (top - bottom) / (2 * zoom), zoom }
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

