import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  DEFAULT_OCR_LANGUAGE,
  OCR_CORE_PATH,
  OCR_ERROR_MESSAGE,
  OCR_LANG_PATH,
  OCR_WORKER_PATH,
  clampOcrProgress,
  createOcrQueue,
  isOcrLanguage,
  mapOcrStatus,
  type OcrProgress,
} from '../../src/core/ocr.ts'
import {
  clearPageOcrText,
  clearSessionOcrText,
  createDocumentSession,
  removePageFromSession,
  type DocumentSession,
  type ScannedPage,
} from '../../src/core/session.ts'

const { createWorkerMock } = vi.hoisted(() => ({
  createWorkerMock: vi.fn(),
}))

vi.mock('tesseract.js', () => ({
  createWorker: createWorkerMock,
  OEM: { LSTM_ONLY: 1 },
}))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makePage(
  id = 'p1',
  overrides: Partial<ScannedPage> = {},
): ScannedPage {
  return {
    id,
    sourceType: 'image',
    originalMeta: { name: `${id}.png` },
    blob: new Blob(['gambar'], { type: 'image/png' }),
    width: 10,
    height: 10,
    rotation: 0,
    filter: 'original',
    redactions: [],
    ...overrides,
  }
}

function makeWorker() {
  return {
    recognize: vi.fn(),
    terminate: vi.fn(),
  }
}

function setupQueue() {
  const session = createDocumentSession('sesi-1')
  const page = makePage('p1')
  session.pages.push(page)
  const progress: OcrProgress[] = []
  const queue = createOcrQueue({
    getSession: () => session,
    onProgress: (value) => progress.push(value),
  })
  return { queue, page, session, progress }
}

function setupStaleHarness() {
  let session = createDocumentSession('sesi-1')
  const page = makePage('p1', { ocrText: 'lama' })
  session.pages.push(page)
  const queue = createOcrQueue({ getSession: () => session })
  return {
    queue,
    page,
    getSession: () => session,
    setSession: (next: DocumentSession) => {
      session = next
    },
  }
}

async function runStaleCase(
  mutate: (harness: ReturnType<typeof setupStaleHarness>) => void,
) {
  const worker = makeWorker()
  const started = createSignal()
  const recognizeDeferred = createDeferred<{ data: { text: string } }>()
  worker.recognize.mockImplementation(() => {
    started.resolve()
    return recognizeDeferred.promise
  })
  worker.terminate.mockResolvedValue(undefined)
  createWorkerMock.mockResolvedValue(worker)

  const harness = setupStaleHarness()
  const runPromise = harness.queue.run(harness.page, 'ind')
  await started.promise
  mutate(harness)
  recognizeDeferred.resolve({ data: { text: 'hasil-baru' } })
  const result = await runPromise
  return { result, worker, harness }
}

beforeEach(() => {
  createWorkerMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('pengaturan OCR lokal', () => {
  it('memakai bahasa default, allowlist, dan helper status/progres aman', () => {
    expect(DEFAULT_OCR_LANGUAGE).toBe('ind+eng')
    expect(isOcrLanguage('ind')).toBe(true)
    expect(isOcrLanguage('eng')).toBe(true)
    expect(isOcrLanguage('ind+eng')).toBe(true)
    expect(isOcrLanguage('fra')).toBe(false)
    expect(isOcrLanguage('')).toBe(false)

    expect(mapOcrStatus('loading tesseract core')).toBe('Memuat mesin OCR...')
    expect(mapOcrStatus('initializing tesseract')).toBe('Menyiapkan mesin OCR...')
    expect(mapOcrStatus('loading language traineddata')).toBe(
      'Memuat model bahasa...',
    )
    expect(mapOcrStatus('loading language traineddata (from cache)')).toBe(
      'Memuat model bahasa...',
    )
    expect(mapOcrStatus('initializing api')).toBe(
      'Menyiapkan pengenalan teks...',
    )
    expect(mapOcrStatus('initialized api')).toBe('Mesin OCR siap...')
    expect(mapOcrStatus('recognizing text')).toBe('Mengenali teks...')
    expect(mapOcrStatus({ secret: 'tidak-boleh' })).toBe('Memproses OCR...')

    expect(clampOcrProgress(0.42)).toBe(0.42)
    expect(clampOcrProgress(1.5)).toBe(1)
    expect(clampOcrProgress(-0.2)).toBe(0)
    expect(clampOcrProgress(Number.NaN)).toBe(0)
    expect(clampOcrProgress('0.5')).toBe(0)
  })

  it('memuat tesseract.js dinamis dengan opsi lokal eksplisit dan menyimpan teks ke memori', async () => {
    const worker = makeWorker()
    worker.recognize.mockResolvedValue({ data: { text: 'Halo dunia' } })
    worker.terminate.mockResolvedValue(undefined)
    createWorkerMock.mockResolvedValue(worker)
    const { queue, page } = setupQueue()

    const result = await queue.run(page, 'ind+eng')

    expect(result).toEqual({
      status: 'success',
      pageId: 'p1',
      characters: 'Halo dunia'.length,
    })
    expect(page.ocrText).toBe('Halo dunia')
    expect(worker.recognize).toHaveBeenCalledWith(page.blob)
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(createWorkerMock).toHaveBeenCalledTimes(1)

    const [langs, oem, options] = createWorkerMock.mock.calls[0]
    expect(langs).toBe('ind+eng')
    expect(oem).toBe(1)
    expect(options).toMatchObject({
      workerPath: OCR_WORKER_PATH,
      corePath: OCR_CORE_PATH,
      langPath: OCR_LANG_PATH,
      gzip: true,
      workerBlobURL: false,
      cacheMethod: 'none',
    })
    expect(typeof options.logger).toBe('function')
    expect(typeof options.errorHandler).toBe('function')
    expect(queue.isRunning()).toBe(false)
  })
})

describe('privasi logger, errorHandler, dan error generik', () => {
  it('memetakan logger ke teks Indonesia statis, clamp progres, dan menyerap payload', async () => {
    const worker = makeWorker()
    worker.recognize.mockResolvedValue({ data: { text: 'ok' } })
    worker.terminate.mockResolvedValue(undefined)
    createWorkerMock.mockImplementation(
      async (
        _langs: unknown,
        _oem: unknown,
        options: {
          logger: (message: Record<string, unknown>) => void
          errorHandler: (error: unknown) => void
        },
      ) => {
        options.logger({
          status: 'recognizing text',
          progress: 2,
          jobId: 'job-rahasia',
          workerId: 'worker-rahasia',
        })
        options.logger({ status: 'status-asing', progress: -1 })
        options.logger({
          status: 'loading language traineddata (from cache)',
          progress: Number.NaN,
        })
        options.errorHandler({ message: 'error-rahasia-ocr' })
        return worker
      },
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    const { queue, page, progress } = setupQueue()

    const result = await queue.run(page, 'ind')

    expect(result.status).toBe('success')
    expect(progress).toEqual([
      { message: 'Mengenali teks...', progress: 1 },
      { message: 'Memproses OCR...', progress: 0 },
      { message: 'Memuat model bahasa...', progress: 0 },
    ])
    for (const item of progress) {
      expect(Object.keys(item).sort()).toEqual(['message', 'progress'])
    }
    expect(JSON.stringify(progress)).not.toContain('rahasia')
    expect(logSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()

    const logger = createWorkerMock.mock.calls[0][2].logger as (
      message: Record<string, unknown>,
    ) => void
    const progressCount = progress.length
    logger({ status: 'recognizing text', progress: 0.5 })
    expect(progress.length).toBe(progressCount)
  })

  it('mengembalikan error generik tanpa membocorkan raw error Tesseract', async () => {
    const worker = makeWorker()
    worker.recognize.mockRejectedValue(
      new Error('isi-rahasia-dokumen-dari-tesseract'),
    )
    worker.terminate.mockResolvedValue(undefined)
    createWorkerMock.mockResolvedValue(worker)
    const { queue, page } = setupQueue()

    const result = await queue.run(page, 'eng')

    expect(result).toEqual({ status: 'error', code: 'OCR_FAILED' })
    expect(JSON.stringify(result)).not.toContain('rahasia')
    expect(result).not.toHaveProperty('message')
    expect(OCR_ERROR_MESSAGE).toBe('OCR gagal diproses. Coba lagi.')
    expect(page.ocrText).toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(queue.isRunning()).toBe(false)
  })

  it('tetap idle dan bisa menjalankan OCR lagi saat terminate gagal', async () => {
    const worker = makeWorker()
    worker.recognize.mockResolvedValue({ data: { text: 'aman' } })
    worker.terminate.mockRejectedValue(new Error('terminate gagal'))
    createWorkerMock.mockResolvedValue(worker)
    const { queue, page } = setupQueue()

    const first = await queue.run(page, 'ind')

    expect(first.status).toBe('success')
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(queue.isRunning()).toBe(false)

    const second = await queue.run(page, 'eng')

    expect(second.status).toBe('success')
    expect(worker.terminate).toHaveBeenCalledTimes(2)
    expect(queue.isRunning()).toBe(false)
  })
})

describe('antrean serial dan pembatalan', () => {
  it('menolak job kedua saat OCR berjalan dan hanya memakai satu worker', async () => {
    const firstWorker = makeWorker()
    const started = createSignal()
    const recognizeDeferred = createDeferred<{ data: { text: string } }>()
    firstWorker.recognize.mockImplementation(() => {
      started.resolve()
      return recognizeDeferred.promise
    })
    firstWorker.terminate.mockResolvedValue(undefined)

    const secondWorker = makeWorker()
    secondWorker.recognize.mockResolvedValue({ data: { text: 'kedua' } })
    secondWorker.terminate.mockResolvedValue(undefined)

    createWorkerMock
      .mockResolvedValueOnce(firstWorker)
      .mockResolvedValueOnce(secondWorker)
    const { queue, page } = setupQueue()

    const firstRun = queue.run(page, 'ind')
    await started.promise

    expect(queue.isRunning()).toBe(true)
    expect(await queue.run(page, 'eng')).toEqual({ status: 'busy' })
    expect(createWorkerMock).toHaveBeenCalledTimes(1)
    expect(firstWorker.terminate).not.toHaveBeenCalled()

    recognizeDeferred.resolve({ data: { text: 'pertama' } })
    expect(await firstRun).toEqual({
      status: 'success',
      pageId: 'p1',
      characters: 'pertama'.length,
    })
    expect(queue.isRunning()).toBe(false)

    expect((await queue.run(page, 'eng')).status).toBe('success')
    expect(createWorkerMock).toHaveBeenCalledTimes(2)
  })

  it('membatalkan di tengah recognize dengan terminate segera dan sekali saja', async () => {
    const worker = makeWorker()
    const started = createSignal()
    const recognizeDeferred = createDeferred<{ data: { text: string } }>()
    worker.recognize.mockImplementation(() => {
      started.resolve()
      return recognizeDeferred.promise
    })
    worker.terminate.mockResolvedValue(undefined)
    createWorkerMock.mockResolvedValue(worker)
    const { queue, page, progress } = setupQueue()

    const runPromise = queue.run(page, 'ind')
    await started.promise

    const logger = createWorkerMock.mock.calls[0][2].logger as (
      message: Record<string, unknown>,
    ) => void
    const progressCount = progress.length
    queue.cancel()
    queue.cancel()

    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(await runPromise).toEqual({ status: 'cancelled' })
    expect(queue.isRunning()).toBe(false)
    expect(page.ocrText).toBeUndefined()

    logger({ status: 'recognizing text', progress: 0.5 })
    expect(progress.length).toBe(progressCount)

    recognizeDeferred.reject(new Error('rejection-lambat-rahasia'))
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(page.ocrText).toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })

  it('menandai batal saat createWorker masih inisialisasi lalu terminate begitu handle tersedia', async () => {
    const worker = makeWorker()
    worker.recognize.mockResolvedValue({ data: { text: 'tidak-dipanggil' } })
    worker.terminate.mockResolvedValue(undefined)
    const createStarted = createSignal()
    const createDeferredWorker = createDeferred<typeof worker>()
    createWorkerMock.mockImplementation(() => {
      createStarted.resolve()
      return createDeferredWorker.promise
    })
    const { queue, page } = setupQueue()

    const runPromise = queue.run(page, 'ind')
    await createStarted.promise

    queue.cancel()
    expect(queue.isRunning()).toBe(true)
    expect(worker.recognize).not.toHaveBeenCalled()
    expect(worker.terminate).not.toHaveBeenCalled()

    createDeferredWorker.resolve(worker)
    expect(await runPromise).toEqual({ status: 'cancelled' })

    expect(worker.recognize).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(queue.isRunning()).toBe(false)
    expect(page.ocrText).toBeUndefined()
  })
})

describe('penolakan hasil basi', () => {
  it('menolak hasil saat blob halaman berubah', async () => {
    const { result, worker, harness } = await runStaleCase(({ page }) => {
      page.blob = new Blob(['blob-baru'], { type: 'image/png' })
    })
    expect(result).toEqual({ status: 'stale' })
    expect(harness.page.ocrText).toBe('lama')
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(harness.queue.isRunning()).toBe(false)
  })

  it('menolak hasil saat objek halaman diganti', async () => {
    const replacement = makePage('p1')
    const { result, harness } = await runStaleCase(({ getSession }) => {
      getSession().pages[0] = replacement
    })
    expect(result).toEqual({ status: 'stale' })
    expect(harness.page.ocrText).toBe('lama')
    expect(replacement.ocrText).toBeUndefined()
  })

  it('menolak hasil saat halaman dihapus', async () => {
    const { result, harness } = await runStaleCase(({ getSession }) => {
      removePageFromSession(getSession(), 'p1')
    })
    expect(result).toEqual({ status: 'stale' })
    expect(harness.page.ocrText).toBe('lama')
  })

  it('menolak hasil saat sesi diganti', async () => {
    const { result, harness } = await runStaleCase(({ setSession }) => {
      setSession(createDocumentSession('sesi-2'))
    })
    expect(result).toEqual({ status: 'stale' })
    expect(harness.page.ocrText).toBe('lama')
  })
})

describe('pembersihan ocrText', () => {
  it('menghapus ocrText dari satu halaman dan seluruh sesi', () => {
    const first = makePage('a', { ocrText: 'teks-a' })
    const second = makePage('b', { ocrText: 'teks-b' })
    const session = createDocumentSession('sesi-1')
    session.pages.push(first, second)

    clearPageOcrText(first)
    expect('ocrText' in first).toBe(false)
    expect(second.ocrText).toBe('teks-b')

    clearSessionOcrText(session)
    expect('ocrText' in second).toBe(false)
    expect('ocrText' in first).toBe(false)
    expect(first.blob).toBeInstanceOf(Blob)
  })
})
