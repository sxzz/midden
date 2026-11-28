import { useClipboard } from '@vueuse/core'
import { toast } from './useToast'

/**
 * 复制链接 from a menu: the address to the clipboard, through execCommand
 * where there is no clipboard API (plain http, some web views). With no
 * field to select for copying by hand, a failure only says so.
 */
export function useCopyLink() {
  const { copy, copied } = useClipboard({ legacy: true })
  return async (url: string) => {
    // The fallback, execCommand, can throw where it is gone.
    await copy(url).catch(() => {})
    toast(copied.value ? '已复制链接' : '请手动复制链接')
  }
}
