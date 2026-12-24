<script setup lang="ts">
/**
 * Closes a refusal or a note after a copy or download. Such a sentence has no time limit (WCAG 2.2.1): it stays until the person closes it
 * or acts again. The skin then puts the focus back on the button that made it. The React skin's `CloseNote` draws the same markup.
 */
import type { UiStrings } from "@fadenstack/ui";

import Icon from "./Icon.vue";

defineProps<{ strings: UiStrings }>();
defineEmits<{ close: [] }>();
</script>

<template>
  <button type="button" class="fdn-icon-button fdn-small fdn-note-close" :aria-label="strings.close" :title="strings.close" @click="$emit('close')">
    <Icon name="close" :size="14" />
  </button>
</template>
