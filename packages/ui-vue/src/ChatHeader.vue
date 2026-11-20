<script setup lang="ts">
/**
 * The panel's top bar: the agent's title, (the `title-extra` slot) the host's small badge right after it, the history, a new chat,
 * (the default slot) the host's own buttons, and the settings: the language, (the `settings` slot) the host's own items, and About.
 * The tool mode and the thinking pill are in the composer's bottom row.
 */
import type { AgentChatViewModel } from "@fadenstack/ui";

import { useViewModel } from "./composables.js";
import HistoryMenu from "./HistoryMenu.vue";
import Icon from "./Icon.vue";
import SettingsMenu from "./SettingsMenu.vue";

const props = defineProps<{ chat: AgentChatViewModel }>();
const slots = defineSlots<{ default?(): unknown; settings?(): unknown; "title-extra"?(): unknown }>();
const chat = useViewModel(() => props.chat);
</script>

<template>
  <header class="fdn-header">
    <div class="fdn-header-heading">
      <div class="fdn-header-title" :title="chat.title" dir="auto">{{ chat.title }}</div>
      <slot name="title-extra" />
    </div>
    <HistoryMenu :chat="chat" />
    <button
      type="button"
      class="fdn-icon-button"
      :title="chat.strings.newChat"
      :aria-label="chat.strings.newChat"
      :disabled="!chat.isReady || chat.isBusy"
      @click="chat.newChat()"
    >
      <Icon name="plus" />
    </button>
    <slot />
    <SettingsMenu :chat="chat">
      <template v-if="slots.settings" #default><slot name="settings" /></template>
    </SettingsMenu>
  </header>
</template>
