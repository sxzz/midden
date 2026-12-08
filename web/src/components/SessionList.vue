<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client, type WebSession } from '../api'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { useStale } from '../composables/useStale'
import { toast, toastFailure } from '../composables/useToast'
import { deviceName, sessionDetails, sessionParts } from '../sessions'
import ConfirmSheet from './ConfirmSheet.vue'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings -> Login Methods -> Signed-in Devices: every browser and Mini App signed in,
// this one first, and signing the others out.
const {
  data: items,
  error,
  pending,
  load,
} = useStale(() => call(client.sessions.$get()))
onShown(load)
defineExpose({ load })

const busy = shallowRef(false)
const removing = shallowRef<WebSession>()
const removingOthers = shallowRef(false)
const others = computed(() => items.value?.filter((s) => !s.current) ?? [])

async function act(request: () => Promise<unknown>, done: string) {
  if (busy.value) return
  busy.value = true
  try {
    await request()
    toast(done)
    await load()
  } catch (e) {
    toastFailure(e)
  } finally {
    removing.value = undefined
    removingOthers.value = false
    busy.value = false
  }
}
function remove() {
  const s = removing.value
  if (!s) return
  void act(
    () => call(client.sessions[':id'].$delete({ param: { id: s.id } })),
    `已退出 ${deviceName(s)}`,
  )
}
function removeOthers() {
  void act(
    () => call(client.sessions['revoke-others'].$post()),
    '已退出其他所有设备',
  )
}
// Not read: read again when it may work now.
useRetry(() => !!error.value, load)
</script>

<template>
  <SkeletonRows v-if="pending" :rows="3" hint label="正在读取已登录的设备" />
  <ListSection v-else footnote="最近使用的时间精确到天。">
    <p v-if="error" class="list-notice" role="alert">
      {{ error }}
    </p>
    <ListRow v-if="error" label="重试" @select="load" />
    <ListRow v-for="s in items" :key="s.id" as="div" class="session">
      {{ deviceName(s)
      }}<span v-if="s.current" class="row-badge">当前设备</span>
      <template #hint
        ><template v-for="(part, i) in sessionParts(s)" :key="i"
          ><template v-if="i"> · </template>{{ part.label
          }}<TimeText
            v-if="part.at"
            :at="part.at"
            :form="part.day ? 'day' : 'short'" /></template
      ></template>
      <template v-if="!s.current" #actions>
        <button
          type="button"
          class="row-action text-destructive"
          :aria-label="`退出 ${deviceName(s)}`"
          :disabled="busy"
          @click="removing = s"
        >
          退出
        </button>
      </template>
    </ListRow>
    <ListRow
      v-if="others.length"
      label="退出其他所有设备"
      variant="destructive"
      :disabled="busy"
      @select="removingOthers = true"
    />
  </ListSection>
  <ConfirmSheet
    :open="!!removing"
    :title="`退出 ${removing ? deviceName(removing) : ''}？`"
    :description="removing ? sessionDetails(removing) : undefined"
    confirm-label="退出"
    :busy="busy"
    @confirm="remove"
    @cancel="removing = undefined"
  />
  <ConfirmSheet
    :open="removingOthers"
    :title="`退出其他${others.length}个设备？`"
    confirm-label="退出其他所有设备"
    :busy="busy"
    @confirm="removeOthers"
    @cancel="removingOthers = false"
  />
</template>
