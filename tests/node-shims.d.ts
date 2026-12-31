declare module 'node:fs' {
  export function readFileSync(path: string | URL): Uint8Array
  export function readdirSync(path: string | URL): string[]
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: Uint8Array): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: 'sha256'): Hash
}

declare module 'node:zlib' {
  export function gunzipSync(data: Uint8Array): Uint8Array
}
