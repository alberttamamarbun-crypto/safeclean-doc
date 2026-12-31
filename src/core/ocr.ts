import type { DocumentSession, ScannedPage } from './session.ts'

export const OCR_LANGUAGES = ['ind', 'eng', 'ind+eng'] as const
export type OcrLanguage = (typeof OCR_LANGUAGES)[number]
export const DEFAULT_OCR_LANGUAGE: OcrLanguage = 'ind+eng'

export const OCR_WORKER_PATH = '/ocr/worker.min.js'
export const OCR_CORE_PATH = '/ocr/tesseract-core-lstm.js'
export const OCR_LANG_PATH = '/ocr'

export const OCR_ERROR_MESSAGE = 'OCR gagal diproses. Coba lagi.'

export interface OcrProgress {
  message: string
  progress: number
}

export type OcrRunResult =
  | { status: 'success'; pageId: string; characters: number }
  | { status: 'cancelled' }
  | { status: 'stale' }
  | { status: 'busy' }
  | { status: 'error'; code: 'OCR_FAILED' }

export interface OcrQueueOptions {
  getSession: () => DocumentSession
  onProgress?: (progress: OcrProgress) => void
}

export interface OcrQueue {
  run: (page: ScannedPage, language: OcrLanguage) => Promise<OcrRunResult>
  cancel: () => void
  cancelPage: (pageId: string) => void
  isRunning: () => boolean
  dispose: () => void
}

interface OcrWorkerHandle {
  recognize: (image: Blob) => Promise<{ data?: { text?: unknown } }>
  terminate: () => Promise<unknown>
}

interface ActiveJob {
  token: number
  page: ScannedPage
  pageId: string
  blob: Blob
  session: DocumentSession
  controller: AbortController
  cancel: () => void
}

export function isOcrLanguage(value: string): value is OcrLanguage {
  return (OCR_LANGUAGES as readonly string[]).includes(value)
}

export function clampOcrProgress(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function mapOcrStatus(status: unknown): string {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : ''
  if (normalized === 'loading tesseract core') return 'Memuat mesin OCR...'
  if (normalized === 'initializing tesseract') return 'Menyiapkan mesin OCR...'
  if (normalized.startsWith('loading language traineddata')) {
    return 'Memuat model bahasa...'
  }
  if (normalized === 'initializing api') return 'Menyiapkan pengenalan teks...'
  if (normalized === 'initialized api') return 'Mesin OCR siap...'
  if (normalized === 'recognizing text') return 'Mengenali teks...'
  return 'Memproses OCR...'
}

export function createOcrQueue(options: OcrQueueOptions): OcrQueue {
  let activeJob: ActiveJob | null = null
  let running = false
  let nextToken = 0

  function isTargetCurrent(job: ActiveJob): boolean {
    if (options.getSession() !== job.session) return false
    if (!job.session.pages.includes(job.page)) return false
    if (job.page.id !== job.pageId) return false
    return job.page.blob === job.blob
  }

  async function run(
    page: ScannedPage,
    language: OcrLanguage,
  ): Promise<OcrRunResult> {
    if (running) return { status: 'busy' }
    if (!isOcrLanguage(language)) {
      return { status: 'error', code: 'OCR_FAILED' }
    }

    const session = options.getSession()
    if (!session.pages.includes(page)) return { status: 'stale' }

    running = true
    const token = ++nextToken
    const controller = new AbortController()
    let worker: OcrWorkerHandle | null = null
    let terminated = false
    let terminatePromise: Promise<void> | null = null

    const safeTerminate = (): Promise<void> => {
      if (terminatePromise) return terminatePromise
      const target = worker
      if (terminated || !target) return Promise.resolve()
      terminated = true
      terminatePromise = (async () => {
        try {
          await target.terminate()
        } catch {
          return
        }
      })()
      return terminatePromise
    }

    const job: ActiveJob = {
      token,
      page,
      pageId: page.id,
      blob: page.blob,
      session,
      controller,
      cancel: () => {
        controller.abort()
        void safeTerminate()
      },
    }
    activeJob = job

    const abortPromise = new Promise<'aborted'>((resolve) => {
      if (controller.signal.aborted) {
        resolve('aborted')
        return
      }
      controller.signal.addEventListener(
        'abort',
        () => resolve('aborted'),
        { once: true },
      )
    })

    const logger = (message: {
      status?: unknown
      progress?: unknown
    }): void => {
      if (activeJob?.token !== token || controller.signal.aborted) return
      const progress: OcrProgress = {
        message: mapOcrStatus(message?.status),
        progress: clampOcrProgress(message?.progress),
      }
      try {
        options.onProgress?.(progress)
      } catch {
        return
      }
    }

    try {
      const tesseract = await import('tesseract.js')
      if (controller.signal.aborted) return { status: 'cancelled' }

      const createdWorker = await tesseract.createWorker(
        language,
        tesseract.OEM.LSTM_ONLY,
        {
          workerPath: OCR_WORKER_PATH,
          corePath: OCR_CORE_PATH,
          langPath: OCR_LANG_PATH,
          gzip: true,
          workerBlobURL: false,
          cacheMethod: 'none',
          logger,
          errorHandler: () => undefined,
        },
      )
      worker = createdWorker

      if (controller.signal.aborted) {
        await safeTerminate()
        return { status: 'cancelled' }
      }
      if (!isTargetCurrent(job)) {
        await safeTerminate()
        return { status: 'stale' }
      }

      const recognizeOutcome = Promise.resolve()
        .then(() => createdWorker.recognize(page.blob))
        .then(
          (result) => ({ kind: 'result' as const, result }),
          () => ({ kind: 'error' as const }),
        )
      const outcome = await Promise.race([recognizeOutcome, abortPromise])

      if (outcome === 'aborted' || controller.signal.aborted) {
        return { status: 'cancelled' }
      }
      if (outcome.kind === 'error') {
        return { status: 'error', code: 'OCR_FAILED' }
      }

      const text = outcome.result?.data?.text
      if (typeof text !== 'string') {
        return { status: 'error', code: 'OCR_FAILED' }
      }
      if (!isTargetCurrent(job)) return { status: 'stale' }

      page.ocrText = text
      return {
        status: 'success',
        pageId: page.id,
        characters: text.length,
      }
    } catch {
      if (controller.signal.aborted) return { status: 'cancelled' }
      return { status: 'error', code: 'OCR_FAILED' }
    } finally {
      await safeTerminate()
      if (activeJob === job) activeJob = null
      running = false
    }
  }

  function cancel(): void {
    activeJob?.cancel()
  }

  function cancelPage(pageId: string): void {
    if (activeJob?.pageId === pageId) activeJob.cancel()
  }

  function isRunning(): boolean {
    return running
  }

  function dispose(): void {
    cancel()
  }

  return { run, cancel, cancelPage, isRunning, dispose }
}
