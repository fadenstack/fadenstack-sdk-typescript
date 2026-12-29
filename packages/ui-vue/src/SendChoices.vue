<script setup lang="ts">
/**
 * Beside "Send after this step": the other ways to send while a turn runs, when the answer is finished or at once after a stop.
 * Enter or Space opens the menu, the arrows move, Enter or Space picks, Escape closes and the focus returns to the button.
 */
import { nextTick, ref, useTemplateRef, watch } from "vue";

import type { AgentChatViewModel } from "@fadenstack/ui";
import { focusCurrentItem, menuKey } from "@fadenstack/ui-web";

import { useDismiss, useViewModel, vKeepInside } from "./composables.js";
import Icon from "./Icon.vue";

const props = defineProps<{ chat: AgentChatViewModel }>();
const chat = useViewModel(() => props.chat);
const open = ref(false);
const anchor = useTemplateRef<HTMLDivElement>("anchor");
const button = useTemplateRef<HTMLButtonElement>("button");
const menu = useTemplateRef<HTMLDivElement>("menu");
const close = () => {
  open.value = false;
};
useDismiss(() => open.value, close, anchor);
watch(open, async (shown) => {
  if (!shown) return;
  await nextTick();
  if (menu.value) focusCurrentItem(menu.value);
}, { flush: "post" });

function onKeyDown(e: KeyboardEvent): void {
  if (menu.value && menuKey(menu.value, e) === "close") {
    close();
    button.value?.focus();
  }
}

function choose(send: "queue" | "stopAndSend"): void {
  close();
  chat.value[send]();
  chat.value.requestComposerFocus(); // the composer is empty again: the button that opened this is off
}
</script>

<template>
  <div ref="anchor" class="fdn-menu-anchor">
    <button ref="button" type="button" class="fdn-icon-button fdn-send-more" aria-haspopup="menu" :aria-expanded="open"
      :aria-label="chat.strings.sendChoices" :title="chat.strings.sendChoices" :disabled="!chat.canSteer" @click="open = !open">
      <Icon name="chevron" :size="14" />
    </button>
    <div v-if="open" ref="menu" v-keep-inside class="fdn-menu" role="menu" :aria-label="chat.strings.sendChoices" @keydown="onKeyDown">
      <button type="button" role="menuitem" class="fdn-menu-item" :disabled="!chat.canSteer" @click="choose('queue')">
        <span class="fdn-menu-label">{{ chat.strings.sendWhenFinished }}</span>
      </button>
      <button type="button" role="menuitem" class="fdn-menu-item" :disabled="!chat.canSteer" @click="choose('stopAndSend')">
        <span class="fdn-menu-label">{{ chat.strings.stopAndSend }}</span>
      </button>
    </div>
  </div>
</template>
