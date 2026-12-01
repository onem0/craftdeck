// Turns any image the browser can read (PNG, JPEG, GIF, WebP, SVG …) into a server list icon: a 64×64 PNG of at
// most 20 KB. A 64×64 PNG that is small enough stays as it is (exact pixels); small pixel art is scaled up without
// blurring; when the PNG is too large the colours are reduced step by step.
export const ICON_SIZE = 64
export const ICON_MAX_BYTES = 20 * 1024

export type IconFit = 'cover' | 'contain'

function loadImage (file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image the browser can read')) }
    img.src = url
  })
}

function toPng (canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'))
}

export async function fileToIcon (file: File, fit: IconFit = 'cover'): Promise<Blob> {
  const img = await loadImage(file)
  const w = img.naturalWidth || ICON_SIZE, h = img.naturalHeight || ICON_SIZE
  if (file.type === 'image/png' && w === ICON_SIZE && h === ICON_SIZE && file.size <= ICON_MAX_BYTES) return file
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = ICON_SIZE
  const ctx = canvas.getContext('2d')!
  // pixel art (both sides at most 64 px) stays sharp, photos are smoothed
  ctx.imageSmoothingEnabled = w > ICON_SIZE || h > ICON_SIZE
  ctx.imageSmoothingQuality = 'high'
  if (fit === 'cover') {
    const side = Math.min(w, h)
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, ICON_SIZE, ICON_SIZE)
  } else {
    const scale = Math.min(ICON_SIZE / w, ICON_SIZE / h)
    const dw = Math.round(w * scale), dh = Math.round(h * scale)
    ctx.drawImage(img, 0, 0, w, h, Math.floor((ICON_SIZE - dw) / 2), Math.floor((ICON_SIZE - dh) / 2), dw, dh)
  }
  let png = await toPng(canvas)
  if (png.size <= ICON_MAX_BYTES) return png
  const original = ctx.getImageData(0, 0, ICON_SIZE, ICON_SIZE)
  for (const bits of [6, 5, 4, 3]) {
    const step = 256 >> bits
    const d = new ImageData(new Uint8ClampedArray(original.data), ICON_SIZE, ICON_SIZE)
    for (let i = 0; i < d.data.length; i++) d.data[i] = Math.min(255, Math.round(d.data[i]! / step) * step)
    ctx.putImageData(d, 0, 0)
    png = await toPng(canvas)
    if (png.size <= ICON_MAX_BYTES) return png
  }
  throw new Error('the picture stays larger than 20 KB as a 64×64 PNG')
}
