<script setup vapor lang="ts">
import { RouterLink } from 'vue-router/experimental/vapor'
import { folderLink as link } from '../folders'
import type { LibraryFolder } from '../api'
defineProps<{ folders: LibraryFolder[] }>()
</script>

<template>
  <!-- One scrolling line, so many folders never push the list down. The
       padding keeps focus rings from being clipped by the scroller. -->
  <nav
    v-if="folders.length"
    class="mb-1 px-gutter pb-1.5 pt-0.5 overscroll-x-contain flex gap-2 [scrollbar-width:none] overflow-x-auto -mt-0.5 [&::-webkit-scrollbar]:hidden"
    aria-label="收藏夹"
  >
    <RouterLink
      v-for="folder in folders"
      :key="folder.id"
      class="text-text leading-[1.3] py-0 pl-2.5 pr-3 rounded-full bg-fill inline-flex flex-none gap-1.5 max-w-[70%] min-h-8.5 items-center text-14 active:opacity-70"
      :to="link(folder)"
    >
      <span class="i-lucide-folder text-subtle size-4" aria-hidden="true" />
      <span class="min-w-0 truncate">{{ folder.name }}</span>
      <span class="text-subtle flex-none tabular-nums text-13">{{
        folder.count
      }}</span>
    </RouterLink>
  </nav>
</template>
