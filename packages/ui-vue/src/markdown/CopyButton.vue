<script setup lang="ts">
/**
 * A copy button that shows a tick for a moment after copying. A copy that could not get its AI mark (`copy` gives `"refused"`) shows why
 * instead; one copied without the mark because the server adds none (`"unmarked"`) or the own AI's device could not sign it (`"unsigned"`)
 * shows its note. Such a sentence stays until the person closes it or copies again. A copy that ends after a later one started shows
 * nothing, and a copy the clipboard did not take shows nothing.
 */
import { onBeforeUnmount, ref } from "vue";

import type { UiStrings } from "@fadenstack/ui";
import { COPIED_MS } from "@fadenstack/ui-web";

import CloseNote from "../CloseNote.vue";
import Icon from "../Icon.vue";

const props = defineProps<{ label: string; strings: UiStrings; copy: () => unknown }>();
const state = ref<"copied" | "unmarked" | "unsigned" | "refused" | undefined>();
const button = ref<HTMLButtonElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let latest = 0;

function onClick(): void {
  const run = ++latest;
  void Promise.resolve(props.copy()).then((result) => {
    if (result === "failed" || run !== latest) return;
    const sentence = result === "refused" || result === "unmarked" || result === "unsigned";
    state.value = sentence ? result : "copied";
    clearTimeout(timer);
    if (!sentence) timer = setTimeout(() => (state.value = undefined), COPIED_MS);
  }, () => undefined);
}
function close(): void {
  state.value = undefined;
  button.value?.focus();
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <button ref="button" type="button" class="fdn-icon-button fdn-small" :aria-label="label"
    :title="state === 'copied' || state === 'unmarked' || state === 'unsigned' ? strings.copied : state === 'refused' ? strings.copyRefused : label" @click="onClick">
    <Icon :name="state === 'copied' || state === 'unmarked' || state === 'unsigned' ? 'check' : 'copy'" :size="14" />
  </button>
  <span v-if="state === 'refused'" class="fdn-copy-status fdn-refused" role="alert">{{ strings.copyRefused }}</span>
  <span v-else-if="state === 'unmarked'" class="fdn-copy-status" role="status">{{ strings.unmarkedNote }}</span>
  <span v-else-if="state === 'unsigned'" class="fdn-copy-status" role="status">{{ strings.unsignedNote }}</span>
  <CloseNote v-if="state !== undefined && state !== 'copied'" :strings="strings" @close="close" />
</template>
