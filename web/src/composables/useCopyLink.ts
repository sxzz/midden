import { useClipboard } from '@vueuse/core'
import { toast } from './useToast'

/**
 * Copy link from a menu, as ShareSheet copies: without a clipboard (plain
 * http, some web views) there is no field here to select for copying by
 * hand, so only the message says so.
 */
export function useCopyLink() {
  const { copy, copied } = useClipboard()
  /** `name` says which link was copied (「本站链接」). */
  return async (url: string, name: string) => {
    await copy(url).catch(() => {})
    toast(copied.value ? `已复制${name}` : '请手动复制链接')
  }
}
