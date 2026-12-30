import { describe, expect, it } from 'vitest'
import {
  createDocumentSession,
  normalizeRedactionBox,
} from '../../src/core/session.ts'

describe('normalizeRedactionBox', () => {
  it('mengunci keempat tepi ke rentang 0..1', () => {
    expect(normalizeRedactionBox({ x: -0.2, y: 0.1, w: 0.5, h: 1.5 })).toEqual({
      x: 0,
      y: 0.1,
      w: 0.3,
      h: 0.9,
    })
  })

  it('menghasilkan lebar dan tinggi 0 untuk w/h negatif', () => {
    expect(normalizeRedactionBox({ x: 0.25, y: 0.5, w: -0.3, h: -0.2 })).toEqual({
      x: 0.25,
      y: 0.5,
      w: 0,
      h: 0,
    })
  })

  it('memotong kotak yang melewati tepi kanan dan bawah', () => {
    const box = normalizeRedactionBox({ x: 0.8, y: 0.7, w: 0.5, h: 0.5 })
    expect(box.x).toBe(0.8)
    expect(box.y).toBe(0.7)
    expect(box.w).toBeCloseTo(0.2, 10)
    expect(box.h).toBeCloseTo(0.3, 10)
  })
})

describe('createDocumentSession', () => {
  it('membuat sesi kosong dengan id stabil', () => {
    const session = createDocumentSession('sesi-1', 1_700_000_000_000)
    expect(session.id).toBe('sesi-1')
    expect(session.pages).toEqual([])
    expect(session.exportPreset).toBe('500KB')
    expect(session.createdAt).toBe(1_700_000_000_000)
  })
})
