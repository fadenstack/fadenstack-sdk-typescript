<script setup lang="ts">
/**
 * A copy button that shows a tick for a moment after copying. A copy that could not get its AI mark (`copy` gives `"refused"`) shows
 * why instead, as long as a note; one copied without the mark because the server adds none (`"unmarked"`) or the own AI's device could not sign it
 * (`"unsigned"`) shows its note; a copy the clipboard did not take shows nothing.
 */
import { onBeforeUnmount, ref } from "vue";

import type { UiStrings } from "@fadenstack/ui";
import { COPIED_MS, UNMARKED_NOTE_MS } from "@fadenstack/ui-web";

import Icon from "../Icon.vue";

const props = defineProps<{ label: string; strings: UiStrings; copy: () => unknown }>();
const state = ref<"copied" | "unmarked" | "unsigned" | "refused" | undefined>();
let timer: ReturnType<typeof setTimeout> | undefined;

function onClick(): void {
  void Promise.resolve(props.copy()).then((result) => {
    if (result === "failed") return;
    state.value = result === "refused" || result === "unmarked" || result === "unsigned" ? result : "copied";
    clearTimeout(timer);
    timer = setTimeout(() => (state.value = undefined), result === "refused" || result === "unmarked" || result === "unsigned" ? UNMARKED_NOTE_MS : COPIED_MS);
  }, () => undefined);
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <button type="button" class="fdn-icon-button fdn-small" :aria-label="label"
    :title="state === 'copied' || state === 'unmarked' || state === 'unsigned' ? strings.copied : state === 'refused' ? strings.copyRefused : label" @click="onClick">
    <Icon :name="state === 'copied' || state === 'unmarked' || state === 'unsigned' ? 'check' : 'copy'" :size="14" />
  </button>
  <span v-if="state === 'refused'" class="fdn-copy-status fdn-refused" role="alert">{{ strings.copyRefused }}</span>
  <span v-else-if="state === 'unmarked'" class="fdn-copy-status" role="status">{{ strings.unmarkedNote }}</span>
  <span v-else-if="state === 'unsigned'" class="fdn-copy-status" role="status">{{ strings.unsignedNote }}</span>
</template>
