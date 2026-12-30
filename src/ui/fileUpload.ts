import { ALLOWED_IMAGE_MIMES } from '../core/imageValidation.ts'

const ACCEPT_ATTRIBUTE = ALLOWED_IMAGE_MIMES.join(',')

export interface FileInputButtonOptions {
  label: string
  capture?: 'environment'
  onFile: (file: File) => void
  onOpen?: () => void
}

export interface FileInputButton {
  root: HTMLElement
  button: HTMLButtonElement
  input: HTMLInputElement
}

export function createFileInputButton(
  options: FileInputButtonOptions,
): FileInputButton {
  const root = document.createElement('div')
  root.className = 'file-input'

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'button secondary'
  button.textContent = options.label

  const input = document.createElement('input')
  input.type = 'file'
  input.accept = ACCEPT_ATTRIBUTE
  input.hidden = true
  if (options.capture) {
    input.setAttribute('capture', options.capture)
  }

  input.addEventListener('change', () => {
    const file = input.files?.[0]
    input.value = ''
    if (file) {
      options.onFile(file)
    }
  })

  button.addEventListener('click', () => {
    options.onOpen?.()
    input.click()
  })

  root.append(button, input)
  return { root, button, input }
}
