import { describe, expect, it } from 'vitest'
import { MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS } from '../../src/core/imageValidation.ts'
import {
  DEFAULT_QUAD_INSET,
  computeExtractionScale,
  createFullQuad,
  createInsetQuad,
  estimateOutputSize,
  isValidQuad,
  normalizeQuadFromPixels,
  rotateQuadClockwise,
  rotateRotationClockwise,
  rotatedDimensions,
  toPixelQuad,
  type NormalizedQuad,
} from '../../src/core/quadGeometry.ts'

function expectPoint(
  actual: { x: number; y: number },
  expected: { x: number; y: number },
): void {
  expect(actual.x).toBeCloseTo(expected.x, 10)
  expect(actual.y).toBeCloseTo(expected.y, 10)
}

function expectQuad(actual: NormalizedQuad, expected: NormalizedQuad): void {
  expectPoint(actual.topLeft, expected.topLeft)
  expectPoint(actual.topRight, expected.topRight)
  expectPoint(actual.bottomRight, expected.bottomRight)
  expectPoint(actual.bottomLeft, expected.bottomLeft)
}

describe('geometri quad', () => {
  it('membuat quad penuh dan inset default', () => {
    expect(createFullQuad()).toEqual({
      topLeft: { x: 0, y: 0 },
      topRight: { x: 1, y: 0 },
      bottomRight: { x: 1, y: 1 },
      bottomLeft: { x: 0, y: 1 },
    })

    expectQuad(createInsetQuad(), {
      topLeft: { x: DEFAULT_QUAD_INSET, y: DEFAULT_QUAD_INSET },
      topRight: { x: 1 - DEFAULT_QUAD_INSET, y: DEFAULT_QUAD_INSET },
      bottomRight: { x: 1 - DEFAULT_QUAD_INSET, y: 1 - DEFAULT_QUAD_INSET },
      bottomLeft: { x: DEFAULT_QUAD_INSET, y: 1 - DEFAULT_QUAD_INSET },
    })
    expectQuad(createInsetQuad(0.1), {
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.9, y: 0.1 },
      bottomRight: { x: 0.9, y: 0.9 },
      bottomLeft: { x: 0.1, y: 0.9 },
    })
  })

  it('menormalisasi sudut piksel, clamp, dan mengonversi kembali', () => {
    const quad = normalizeQuadFromPixels(
      {
        topLeft: { x: -20, y: 10 },
        topRight: { x: 1100, y: 40 },
        bottomRight: { x: 900, y: 790 },
        bottomLeft: { x: 20, y: 820 },
      },
      1000,
      800,
    )

    expectQuad(quad, {
      topLeft: { x: 0, y: 0.0125 },
      topRight: { x: 1, y: 0.05 },
      bottomRight: { x: 0.9, y: 0.9875 },
      bottomLeft: { x: 0.02, y: 1 },
    })
    expect(isValidQuad(quad)).toBe(true)

    expect(toPixelQuad(quad, 1000, 800)).toEqual({
      topLeft: { x: 0, y: 10 },
      topRight: { x: 1000, y: 40 },
      bottomRight: { x: 900, y: 790 },
      bottomLeft: { x: 20, y: 800 },
    })
  })

  it('menolak dimensi konversi yang tidak valid', () => {
    expect(() => normalizeQuadFromPixels(createFullQuad(), 0, 800)).toThrow(RangeError)
    expect(() => toPixelQuad(createFullQuad(), 1000, -1)).toThrow(RangeError)
  })

  it('merotasi quad 90 derajat searah jarum jam dan melabeli ulang sudut', () => {
    const source: NormalizedQuad = {
      topLeft: { x: 0.1, y: 0.2 },
      topRight: { x: 0.8, y: 0.15 },
      bottomRight: { x: 0.9, y: 0.85 },
      bottomLeft: { x: 0.05, y: 0.9 },
    }

    expectQuad(rotateQuadClockwise(source), {
      topLeft: { x: 0.1, y: 0.05 },
      topRight: { x: 0.8, y: 0.1 },
      bottomRight: { x: 0.85, y: 0.8 },
      bottomLeft: { x: 0.15, y: 0.9 },
    })

    let rotated = source
    for (let step = 0; step < 4; step += 1) {
      rotated = rotateQuadClockwise(rotated)
    }
    expectQuad(rotated, source)

    expectQuad(rotateQuadClockwise(createFullQuad()), createFullQuad())
    expect(rotateRotationClockwise(0)).toBe(90)
    expect(rotateRotationClockwise(270)).toBe(0)
    expect(rotatedDimensions({ width: 400, height: 300 }, 0)).toEqual({
      width: 400,
      height: 300,
    })
    expect(rotatedDimensions({ width: 400, height: 300 }, 90)).toEqual({
      width: 300,
      height: 400,
    })
    expect(rotatedDimensions({ width: 400, height: 300 }, 180)).toEqual({
      width: 400,
      height: 300,
    })
    expect(rotatedDimensions({ width: 400, height: 300 }, 270)).toEqual({
      width: 300,
      height: 400,
    })
  })
})

describe('validasi quad', () => {
  it('menerima quad konveks berurutan', () => {
    expect(isValidQuad(createFullQuad())).toBe(true)
    expect(isValidQuad(createInsetQuad())).toBe(true)
    expect(isValidQuad(rotateQuadClockwise(createInsetQuad(0.08)))).toBe(true)
  })

  it('menolak quad menyilang (bowtie)', () => {
    const bowtie: NormalizedQuad = {
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.9, y: 0.9 },
      bottomRight: { x: 0.9, y: 0.1 },
      bottomLeft: { x: 0.1, y: 0.9 },
    }
    expect(isValidQuad(bowtie)).toBe(false)
  })

  it('menolak titik bertumpuk dan quad degeneratif', () => {
    const duplicate: NormalizedQuad = {
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.1, y: 0.1 },
      bottomRight: { x: 0.9, y: 0.9 },
      bottomLeft: { x: 0.1, y: 0.9 },
    }
    expect(isValidQuad(duplicate)).toBe(false)

    const collinear: NormalizedQuad = {
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.45, y: 0.1 },
      bottomRight: { x: 0.75, y: 0.1 },
      bottomLeft: { x: 0.9, y: 0.1 },
    }
    expect(isValidQuad(collinear)).toBe(false)

    const tiny: NormalizedQuad = {
      topLeft: { x: 0.01, y: 0.01 },
      topRight: { x: 0.03, y: 0.01 },
      bottomRight: { x: 0.03, y: 0.03 },
      bottomLeft: { x: 0.01, y: 0.03 },
    }
    expect(isValidQuad(tiny)).toBe(false)
  })

  it('menolak quad cekung, di luar rentang, dan non-finite', () => {
    const concave: NormalizedQuad = {
      topLeft: { x: 0.1, y: 0.1 },
      topRight: { x: 0.9, y: 0.1 },
      bottomRight: { x: 0.5, y: 0.4 },
      bottomLeft: { x: 0.1, y: 0.9 },
    }
    expect(isValidQuad(concave)).toBe(false)

    expect(
      isValidQuad({
        ...createFullQuad(),
        topRight: { x: 1.01, y: 0 },
      }),
    ).toBe(false)

    expect(
      isValidQuad({
        ...createFullQuad(),
        bottomLeft: { x: Number.NaN, y: 0.5 },
      }),
    ).toBe(false)

    expect(
      isValidQuad({
        ...createFullQuad(),
        topLeft: { x: Number.POSITIVE_INFINITY, y: 0 },
      }),
    ).toBe(false)
  })
})

describe('estimasi output dan skala ekstraksi', () => {
  it('memperkirakan ukuran output dari quad ternormalisasi', () => {
    expect(estimateOutputSize(createFullQuad(), { width: 1000, height: 800 })).toEqual({
      width: 1000,
      height: 800,
    })
    expect(estimateOutputSize(createInsetQuad(0.1), { width: 1000, height: 800 })).toEqual({
      width: 800,
      height: 640,
    })
  })

  it('tidak memperkecil output yang masih dalam batas', () => {
    expect(
      computeExtractionScale(createFullQuad(), { width: 5000, height: 4000 }),
    ).toBe(1)
    expect(
      computeExtractionScale(createFullQuad(), { width: MAX_IMAGE_EDGE, height: 4000 }),
    ).toBeLessThan(1)
  })

  it('memperkecil output yang melewati batas edge atau piksel', () => {
    const edgeScale = computeExtractionScale(createFullQuad(), {
      width: MAX_IMAGE_EDGE + 2000,
      height: 2000,
    })
    expect(edgeScale).toBeLessThan(1)
    expect(Math.round((MAX_IMAGE_EDGE + 2000) * edgeScale)).toBeLessThanOrEqual(
      MAX_IMAGE_EDGE,
    )

    const pixelScale = computeExtractionScale(createFullQuad(), {
      width: 7000,
      height: 5000,
    })
    expect(pixelScale).toBeLessThan(1)
    const scaledWidth = Math.round(7000 * pixelScale)
    const scaledHeight = Math.round(5000 * pixelScale)
    expect(scaledWidth * scaledHeight).toBeLessThanOrEqual(MAX_IMAGE_PIXELS)
  })
})
