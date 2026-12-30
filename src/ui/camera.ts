import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
} from '../core/imageValidation.ts'

export type CameraErrorCode =
  | 'unsupported'
  | 'denied'
  | 'not-found'
  | 'busy'
  | 'not-ready'
  | 'too-large'
  | 'unknown'

export interface CameraCallbacks {
  onError: (code: CameraErrorCode, message: string) => void
  onCapture: (blob: Blob, width: number, height: number) => void | Promise<void>
  onStop?: () => void
}

export interface CameraController {
  start: () => Promise<boolean>
  capture: () => Promise<void>
  stop: () => void
  dispose: () => void
  isActive: () => boolean
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop()
  }
}

function getErrorName(error: unknown): string {
  if (error instanceof DOMException) return error.name
  if (typeof error === 'object' && error !== null && 'name' in error) {
    return String((error as { name?: unknown }).name)
  }
  return ''
}

function mapCameraError(error: unknown): { code: CameraErrorCode; message: string } {
  const name = getErrorName(error)

  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return {
      code: 'denied',
      message:
        'Akses kamera ditolak atau tidak diizinkan. Gunakan tombol fallback di bawah untuk memilih file.',
    }
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError' ||
    name === 'ConstraintNotSatisfiedError'
  ) {
    return {
      code: 'not-found',
      message:
        'Kamera tidak ditemukan di perangkat ini. Gunakan tombol fallback di bawah untuk memilih file.',
    }
  }

  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    name === 'AbortError'
  ) {
    return {
      code: 'busy',
      message:
        'Kamera sedang dipakai aplikasi lain atau tidak dapat dibuka. Coba lagi atau gunakan tombol fallback.',
    }
  }

  if (name === 'VIDEO_NOT_READY') {
    return {
      code: 'not-ready',
      message:
        'Kamera belum siap. Coba lagi atau gunakan tombol fallback untuk memilih file.',
    }
  }

  if (name === 'CANVAS_UNAVAILABLE' || name === 'ENCODE_FAILED') {
    return {
      code: 'unknown',
      message: 'Foto gagal diproses di perangkat ini. Coba lagi.',
    }
  }

  return {
    code: 'unknown',
    message:
      'Kamera tidak dapat dimulai. Gunakan tombol fallback di bawah untuk memilih file.',
  }
}

function waitForVideoDimensions(
  video: HTMLVideoElement,
  timeoutMs: number,
): Promise<void> {
  if (video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    let timer = 0

    const cleanup = (): void => {
      window.clearTimeout(timer)
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
    }

    const onLoadedMetadata = (): void => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        cleanup()
        resolve()
      }
    }

    const onTimeout = (): void => {
      cleanup()
      const error = new Error('Kamera tidak memberikan dimensi video yang valid.')
      error.name = 'VIDEO_NOT_READY'
      reject(error)
    }

    timer = window.setTimeout(onTimeout, timeoutMs)
    video.addEventListener('loadedmetadata', onLoadedMetadata)
  })
}

export function createCameraController(
  video: HTMLVideoElement,
  callbacks: CameraCallbacks,
): CameraController {
  let activeStream: MediaStream | null = null
  let activeToken = 0
  let disposed = false

  function stop(): void {
    activeToken += 1
    const hadStream = activeStream !== null
    if (activeStream) {
      stopTracks(activeStream)
      activeStream = null
    }
    if (video.srcObject !== null) {
      video.srcObject = null
    }
    if (hadStream) {
      callbacks.onStop?.()
    }
  }

  function handleVisibilityChange(): void {
    if (document.hidden) {
      stop()
    }
  }

  document.addEventListener('visibilitychange', handleVisibilityChange)

  async function start(): Promise<boolean> {
    if (disposed) return false
    stop()

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      callbacks.onError(
        'unsupported',
        'Kamera langsung tidak didukung browser ini. Gunakan tombol fallback untuk memilih file.',
      )
      return false
    }

    const token = ++activeToken
    let stream: MediaStream | null = null

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })

      if (disposed || token !== activeToken) {
        stopTracks(stream)
        return false
      }

      activeStream = stream
      video.muted = true
      video.playsInline = true
      video.autoplay = true
      video.srcObject = stream
      await video.play()

      if (disposed || token !== activeToken) {
        stop()
        return false
      }

      await waitForVideoDimensions(video, 5000)

      if (disposed || token !== activeToken) {
        stop()
        return false
      }

      if (video.videoWidth <= 0 || video.videoHeight <= 0) {
        const error = new Error('Dimensi video tidak valid.')
        error.name = 'VIDEO_NOT_READY'
        throw error
      }

      return true
    } catch (error) {
      const isCurrent = token === activeToken
      if (stream && activeStream === stream) {
        stop()
      } else if (stream) {
        stopTracks(stream)
      }
      if (isCurrent && !disposed) {
        const mapped = mapCameraError(error)
        callbacks.onError(mapped.code, mapped.message)
      }
      return false
    }
  }

  async function capture(): Promise<void> {
    if (disposed) return

    const streamActive =
      activeStream !== null &&
      activeStream.getVideoTracks().some((track) => track.readyState === 'live')

    if (!streamActive) {
      callbacks.onError(
        'not-ready',
        'Kamera belum aktif. Tekan Ambil Foto terlebih dahulu.',
      )
      return
    }

    const width = video.videoWidth
    const height = video.videoHeight

    if (width <= 0 || height <= 0) {
      callbacks.onError(
        'not-ready',
        'Kamera belum siap mengambil gambar. Coba lagi.',
      )
      stop()
      return
    }

    if (
      width > MAX_IMAGE_EDGE ||
      height > MAX_IMAGE_EDGE ||
      width * height > MAX_IMAGE_PIXELS
    ) {
      callbacks.onError(
        'too-large',
        'Resolusi kamera melebihi batas aman. Gunakan tombol fallback untuk memilih file.',
      )
      stop()
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    let blob: Blob | null = null

    try {
      const context = canvas.getContext('2d')
      if (!context) {
        const error = new Error('Canvas 2D tidak tersedia.')
        error.name = 'CANVAS_UNAVAILABLE'
        throw error
      }

      context.drawImage(video, 0, 0, width, height)
      blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) {
              resolve(result)
            } else {
              const error = new Error('Gagal mengodekan foto.')
              error.name = 'ENCODE_FAILED'
              reject(error)
            }
          },
          'image/jpeg',
          0.92,
        )
      })
    } catch (error) {
      if (!disposed) {
        const mapped = mapCameraError(error)
        callbacks.onError(mapped.code, mapped.message)
      }
    } finally {
      canvas.width = 0
      canvas.height = 0
      stop()
    }

    if (blob && !disposed) {
      try {
        await callbacks.onCapture(blob, width, height)
      } catch {
        if (!disposed) {
          callbacks.onError('unknown', 'Foto gagal diproses. Coba lagi.')
        }
      }
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    stop()
  }

  return {
    start,
    capture,
    stop,
    dispose,
    isActive: () =>
      activeStream !== null &&
      activeStream.getVideoTracks().some((track) => track.readyState === 'live'),
  }
}
