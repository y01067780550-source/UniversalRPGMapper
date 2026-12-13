import { el } from './ui.js'

// File objects must be captured synchronously. Chromium clears the backing
// DataTransfer as soon as the drop event returns to the event loop.
export function bindDesktopDrop(receive: (files: File[]) => void) {
  const overlay = el('desktop-drop-overlay')
  const isFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files')
  const hide = () => {
    if (overlay.matches(':popover-open')) overlay.hidePopover()
  }
  const over = (event: DragEvent) => {
    if (!isFile(event)) return
    event.preventDefault()
    event.dataTransfer!.dropEffect = 'copy'
    if (!overlay.matches(':popover-open')) overlay.showPopover()
  }
  window.addEventListener('dragenter', over, true)
  window.addEventListener('dragover', over, true)
  window.addEventListener(
    'dragleave',
    (event) => {
      if (!event.relatedTarget) hide()
    },
    true,
  )
  window.addEventListener('dragend', hide, true)
  window.addEventListener('blur', hide)
  document.addEventListener('visibilitychange', hide)
  window.addEventListener(
    'drop',
    (event) => {
      hide()
      if (!isFile(event)) return
      event.preventDefault()
      event.stopPropagation()
      receive(Array.from(event.dataTransfer!.files))
    },
    true,
  )
}
