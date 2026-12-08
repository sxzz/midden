<script setup vapor lang="ts">
import ListRow from '../components/ui/ListRow.vue'
// For ListRow's tests: a row with a button of its own while `withAction`,
// telling which of them was pressed.
defineProps<{ withAction: boolean; pressed: (what: string) => void }>()
</script>

<template>
  <ListRow
    class="hook"
    aria-haspopup="dialog"
    label="精选"
    hint="收藏夹"
    @select="pressed('row')"
  >
    <template v-if="withAction" #actions>
      <button type="button" class="row-action" @click="pressed('action')">
        取消公开
      </button>
    </template>
  </ListRow>
</template>
