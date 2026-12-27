<script setup lang="ts">
/**
 * Context waiting in the composer. The text is plain content; the buttons after it act: an explicit chip has x (remove); an implicit chip
 * (the page, the open file) has x (leave out of the next message) or + (include it again), and, when the host offers it, + to keep it as a
 * chip of its own. The x or + says what it does, so it has no pressed state: a label that changed with aria-pressed would be read twice.
 */
import { computed } from "vue";

import type { AgentChatViewModel, AttachmentViewModel, UiStrings } from "@fadenstack/ui";

import { useViewModel } from "./composables.js";
import Icon from "./Icon.vue";

const props = defineProps<{ attachment: AttachmentViewModel; chat: AgentChatViewModel; strings: UiStrings }>();
const attachment = useViewModel(() => props.attachment);
const watchedChat = useViewModel(() => props.chat);
// A kept chip of the same item is in the composer ("Keep attached" is hidden then): it changes with the chat's chips and with the chip's own key.
const pinned = computed(() => {
  void watchedChat.value; // the chat's chips changed
  return props.chat.isPinned(attachment.value); // reads the chip's key too, so a moved chip is looked at again
});
</script>

<template>
  <span :class="attachment.implicit && !attachment.included ? 'fdn-chip fdn-chip-off' : 'fdn-chip'">
    <img v-if="attachment.image" class="fdn-chip-image" :src="attachment.image" alt="" />
    <Icon v-else name="page" :size="12" />
    <span class="fdn-chip-title" dir="auto">{{ attachment.title }}</span>
    <span v-if="attachment.subtitle" class="fdn-chip-sub">{{ attachment.subtitle }}</span>
    <template v-if="attachment.implicit">
      <button
        v-if="attachment.included && attachment.pinnable && !pinned"
        type="button"
        class="fdn-chip-action fdn-chip-pin"
        :aria-label="`${strings.pinAttachment} ${attachment.title}`"
        :title="strings.pinAttachment"
        :disabled="attachment.pinning"
        @click="chat.pinAttachment(attachment)"
      >
        <Icon name="plus" :size="12" />
      </button>
      <button
        type="button"
        class="fdn-chip-action fdn-chip-include"
        :aria-label="`${attachment.included ? strings.excludeAttachment : strings.includeAttachment} ${attachment.title}`"
        :title="attachment.included ? strings.excludeAttachment : strings.includeAttachment"
        @click="attachment.toggle()"
      >
        <Icon :name="attachment.included ? 'close' : 'plus'" :size="12" />
      </button>
    </template>
    <button v-else type="button" class="fdn-chip-remove" :aria-label="`${strings.removeAttachment} ${attachment.title}`" @click="chat.removeAttachment(attachment)">
      <Icon name="close" :size="12" />
    </button>
  </span>
</template>
