<script setup lang="ts">
/**
 * The messages written while a turn runs (steering), in the order they go out, each with when it goes and a remove button. The
 * list is there while the turn runs, so a screen reader hears what is added to it.
 */
import { useId } from "vue";

import type { AgentChatViewModel, PendingMessageViewModel } from "@fadenstack/ui";

import { useViewModel } from "./composables.js";
import Icon from "./Icon.vue";

const props = defineProps<{ chat: AgentChatViewModel }>();
const chat = useViewModel(() => props.chat);
const id = useId();

function remove(message: PendingMessageViewModel): void {
  chat.value.removePending(message);
  chat.value.requestComposerFocus(); // the button goes with its message
}
</script>

<template>
  <ul class="fdn-pending" role="list" :aria-label="chat.strings.pendingMessages" aria-live="polite" aria-relevant="additions">
    <li v-for="p in chat.pending" :key="p.key" class="fdn-pending-message">
      <span class="fdn-pending-body">
        <span :id="`${id}-${p.key}`" class="fdn-pending-title" dir="auto" :title="p.text">{{ p.text }}</span>
        <span class="fdn-pending-hint">{{ p.hint }}</span>
      </span>
      <button type="button" class="fdn-icon-button fdn-small" :aria-label="chat.strings.removePending" :title="chat.strings.removePending"
        :aria-describedby="`${id}-${p.key}`" @click="remove(p)">
        <Icon name="close" :size="14" />
      </button>
    </li>
  </ul>
</template>
