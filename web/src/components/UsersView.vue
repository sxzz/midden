<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { menuOpener, type MenuOpener } from '../action-menu'
import { call, client, errorText, type AppUser, type Invite } from '../api'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { toast, toastFailure } from '../composables/useToast'
import {
  deleteEffect,
  inviteLeft,
  revokeEffect,
  roleLabels,
  waysIn,
} from '../users'
import ConfirmSheet from './ConfirmSheet.vue'
import FolderNameSheet from './FolderNameSheet.vue'
import InviteLinkSheet from './InviteLinkSheet.vue'
import ActionMenu from './ui/ActionMenu.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings -> Admin Panel -> Users: who may sign in, by their own nicknames with
// the admin's notes beside them, noting, revoking and deleting them, and
// invites, whose links show again until used. The admin's web session
// alone.
const users = shallowRef<AppUser[]>()
const invites = shallowRef<Invite[]>([])
const error = shallowRef('')
const busy = shallowRef(false)

async function load() {
  try {
    const [u, i] = await Promise.all([
      call(client.users.$get()),
      call(client.invites.$get()),
    ])
    users.value = u
    invites.value = i
    error.value = ''
  } catch (e) {
    error.value = errorText(e)
  }
}
onShown(load)
defineExpose({ load })

/** The user whose menu is open, and how it was opened. */
const chosen = shallowRef<AppUser>()
const opener = shallowRef<MenuOpener>()
function openMenu(user: AppUser, event: MouseEvent) {
  opener.value = menuOpener(event)
  chosen.value = user
}
type Step = 'note' | 'revoke' | 'delete'
const step = shallowRef<{ step: Step; user: AppUser }>()
const stepError = shallowRef('')
function choose(value: Step) {
  const user = chosen.value
  chosen.value = undefined
  stepError.value = ''
  if (user) step.value = { step: value, user }
}

async function act(request: () => Promise<unknown>, done: string) {
  if (busy.value) return
  busy.value = true
  try {
    await request()
    step.value = undefined
    toast(done)
    await load()
  } catch (e) {
    if (step.value?.step === 'note') stepError.value = errorText(e)
    else {
      step.value = undefined
      toastFailure(e)
    }
  } finally {
    busy.value = false
  }
}
function saveNote(note: string) {
  const user = step.value?.user
  if (!user) return
  void act(
    () =>
      call(
        client.users[':id'].$patch({ param: { id: user.id }, json: { note } }),
      ),
    '已保存备注',
  )
}
function revoke() {
  const user = step.value?.user
  if (!user) return
  void act(
    () => call(client.users[':id'].revoke.$post({ param: { id: user.id } })),
    `已撤销${user.name}`,
  )
}
function remove() {
  const user = step.value?.user
  if (!user) return
  void act(
    () => call(client.users[':id'].$delete({ param: { id: user.id } })),
    `已删除${user.name}`,
  )
}

/** Inviting: the label first, then the link. */
const inviting = shallowRef(false)
const inviteError = shallowRef('')
/** The invite whose link shows. */
const link = shallowRef<{
  id: string
  title: string
  url: string | null
  miniAppUrl: string | null
}>()
/** Its links: on the web, and in Telegram while the bot runs. */
const linkOf = (
  invite: Pick<Invite, 'id' | 'label'>,
  links: Pick<Invite, 'url' | 'mini_app_url'>,
) => ({
  id: invite.id,
  title: `邀请${invite.label}`,
  url: links.url,
  miniAppUrl: links.mini_app_url,
})
function invite() {
  inviteError.value = ''
  inviting.value = true
}
async function createInvite(label: string) {
  if (busy.value) return
  busy.value = true
  try {
    const made = await call(client.invites.$post({ json: { label } }))
    inviting.value = false
    link.value = linkOf(made.invite, made)
    await load()
  } catch (e) {
    inviteError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
/** Making a link again, once confirmed: the old one stops working. */
const regenerating = shallowRef<{ id: string; title: string }>()
function askRegenerate() {
  const shown = link.value
  link.value = undefined
  if (shown) regenerating.value = shown
}
async function regenerate() {
  const pending = regenerating.value
  if (!pending || busy.value) return
  busy.value = true
  try {
    const made = await call(
      client.invites[':id'].regenerate.$post({ param: { id: pending.id } }),
    )
    regenerating.value = undefined
    link.value = linkOf(made.invite, made)
    await load()
  } catch (e) {
    regenerating.value = undefined
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
const revokingInvite = shallowRef<Invite>()
async function revokeInvite() {
  const pending = revokingInvite.value
  if (!pending || busy.value) return
  busy.value = true
  try {
    await call(client.invites[':id'].$delete({ param: { id: pending.id } }))
    toast('已撤销邀请')
    await load()
  } catch (e) {
    toastFailure(e)
  } finally {
    revokingInvite.value = undefined
    busy.value = false
  }
}
// Not read: read again when it may work now.
useRetry(() => !!error.value, load)
/** `user`, `revoked`, `invite`, `open` and `note` stay as hooks for the specs; no style of theirs. */
const LABEL = 'min-w-0 flex-1 py-2.5 wrap-anywhere text-16'
const HINT = 'block text-subtle leading-[1.45] text-13'
const BADGE =
  'ml-1.5 rounded-md bg-fill px-1.5 py-0.25 align-[0.125rem] text-subtle text-12'
</script>

<template>
  <SkeletonRows v-if="!users && !error" :rows="2" hint label="正在读取用户" />
  <ListSection v-if="users || error">
    <p
      v-if="error"
      class="leading-[1.5] m-0 px-inset py-3.5 text-15"
      role="alert"
    >
      {{ error }}
    </p>
    <ListButton v-if="error" label="重试" @select="load" />
    <component
      :is="u.role === 'admin' ? 'div' : 'button'"
      v-for="u in users"
      :key="u.id"
      :type="u.role === 'admin' ? undefined : 'button'"
      class="user text-text pl-inset text-left hairline-between flex min-h-14 w-full [--hairline-start:var(--inset)] items-center"
      :class="[
        u.role === 'admin' ? '' : 'pr-inset pressable',
        u.revoked_at && 'revoked',
      ]"
      :aria-haspopup="u.role === 'admin' ? undefined : 'menu'"
      @click="u.role === 'admin' ? undefined : openMenu(u, $event)"
    >
      <span :class="[LABEL, u.revoked_at && 'text-subtle']"
        >{{ u.name
        }}<span v-if="u.note" class="note text-subtle ml-1.5 text-14">{{
          u.note
        }}</span
        ><span :class="BADGE">{{
          u.revoked_at ? '已撤销' : roleLabels[u.role]
        }}</span
        ><small :class="HINT"
          >加入于<TimeText :at="u.created_at" /> · {{ waysIn(u) }}</small
        ><small v-if="u.last_used_at" :class="HINT"
          >最近使用于<TimeText :at="u.last_used_at" form="day" /></small
      ></span>
    </component>
    <ListButton v-if="users" label="邀请" :disabled="busy" @select="invite" />
  </ListSection>
  <ListSection v-if="invites.length" title="邀请">
    <div
      v-for="i in invites"
      :key="i.id"
      class="invite text-text pl-inset text-left hairline-between flex min-h-14 w-full [--hairline-start:var(--inset)] items-center"
    >
      <button
        type="button"
        class="open text-text text-left pressable flex flex-1 min-w-0 items-center self-stretch"
        aria-haspopup="dialog"
        @click="link = linkOf(i, i)"
      >
        <span :class="LABEL"
          >{{ i.label }}<small :class="HINT">{{ inviteLeft(i) }}</small></span
        >
      </button>
      <button
        type="button"
        class="text-destructive px-inset pressable flex-none min-h-11 text-15 disabled:text-subtle"
        :aria-label="`撤销邀请${i.label}`"
        :disabled="busy"
        @click="revokingInvite = i"
      >
        撤销
      </button>
    </div>
  </ListSection>
  <ActionMenu
    v-slot="{ item }"
    :open="!!chosen"
    :opener="opener"
    :label="chosen?.name ?? ''"
    @cancel="chosen = undefined"
  >
    <button type="button" class="action" v-bind="item" @click="choose('note')">
      备注
    </button>
    <button
      v-if="!chosen?.revoked_at"
      type="button"
      class="action destructive"
      v-bind="item"
      @click="choose('revoke')"
    >
      撤销
    </button>
    <button
      type="button"
      class="action destructive"
      v-bind="item"
      @click="choose('delete')"
    >
      删除
    </button>
  </ActionMenu>
  <FolderNameSheet
    :open="step?.step === 'note'"
    title="备注"
    confirm-label="保存"
    label="备注"
    placeholder="备注"
    :maxlength="32"
    :name="step?.user.note ?? ''"
    optional
    :busy="busy"
    :error="stepError"
    @submit="saveNote"
    @cancel="step = undefined"
  />
  <ConfirmSheet
    :open="step?.step === 'revoke'"
    :title="`撤销${step?.user.name ?? ''}？`"
    :description="step ? revokeEffect(step.user) : undefined"
    confirm-label="撤销"
    :busy="busy"
    @confirm="revoke"
    @cancel="step = undefined"
  />
  <ConfirmSheet
    :open="step?.step === 'delete'"
    :title="`删除${step?.user.name ?? ''}？`"
    :description="step ? deleteEffect(step.user) : undefined"
    confirm-label="删除"
    :busy="busy"
    @confirm="remove"
    @cancel="step = undefined"
  />
  <FolderNameSheet
    :open="inviting"
    title="邀请"
    confirm-label="生成链接"
    label="备注"
    placeholder="备注"
    :maxlength="32"
    :busy="busy"
    :error="inviteError"
    @submit="createInvite"
    @cancel="inviting = false"
  />
  <InviteLinkSheet
    :open="!!link"
    :title="link?.title ?? ''"
    :url="link?.url ?? null"
    :mini-app-url="link?.miniAppUrl ?? null"
    @done="link = undefined"
    @regenerate="askRegenerate"
  />
  <ConfirmSheet
    :open="!!regenerating"
    title="重新生成链接？"
    description="原链接立即失效。"
    confirm-label="重新生成"
    :busy="busy"
    @confirm="regenerate"
    @cancel="regenerating = undefined"
  />
  <ConfirmSheet
    :open="!!revokingInvite"
    :title="`撤销邀请${revokingInvite?.label ?? ''}？`"
    description="链接立即失效。"
    confirm-label="撤销邀请"
    :busy="busy"
    @confirm="revokeInvite"
    @cancel="revokingInvite = undefined"
  />
</template>
