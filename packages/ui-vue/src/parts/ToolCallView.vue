<script setup lang="ts">
import type { ToolCallPart, UiStrings } from "@fadenstack/ui";
import { toolBadges, toolClassName, toolDangerBadge, toolDecisionClassName, toolLineName, toolStatusIcon } from "@fadenstack/ui-web";

import { useViewModel } from "../composables.js";
import Icon from "../Icon.vue";
import Spinner from "../Spinner.vue";

/** One tool call: a line ("Ran read_page"), expandable to its input and output. */
const props = defineProps<{ part: ToolCallPart; strings: UiStrings }>();
const part = useViewModel(() => props.part);
</script>

<template>
  <div :class="toolClassName(part)">
    <button type="button" class="fdn-tool-line" :aria-expanded="part.isExpanded" :disabled="!part.hasDetails"
      :aria-label="toolLineName(part, strings)" @click="part.toggle()">
      <span class="fdn-tool-status"><Icon v-if="toolStatusIcon(part)" :name="toolStatusIcon(part)!" :size="14" /><Spinner v-else /></span>
      <span class="fdn-tool-title">{{ part.title }}</span>
      <span v-if="part.hasDecision" :class="toolDecisionClassName(part)">{{ part.decision }}</span>
      <span v-for="badge in toolBadges(part, strings)" :key="badge.className" :class="badge.className">{{ badge.text }}</span>
      <span class="fdn-tool-duration">{{ part.durationText }}</span>
      <span v-if="part.hasDetails" :class="part.isExpanded ? 'fdn-chevron fdn-open' : 'fdn-chevron'"><Icon name="chevron" :size="14" /></span>
    </button>
    <div v-if="part.isExpanded" class="fdn-tool-details">
      <!-- What the folded approval card said: a danger badge and an MCP tool's origin, why it asked, what the call acts on,
           the reason given for declining, and the arguments where the line has none of its own. -->
      <div v-if="toolDangerBadge(part) || part.sourceLine" class="fdn-tool-source">
        <span v-if="toolDangerBadge(part)" :class="toolDangerBadge(part)!.className">{{ toolDangerBadge(part)!.text }}</span>
        <span v-if="part.sourceLine" class="fdn-approval-from"><Icon name="extension" :size="14" /><span>{{ part.sourceLine }}</span></span>
      </div>
      <p v-if="part.whyAsked" class="fdn-tool-why" dir="auto">{{ part.whyAsked }}</p>
      <p v-if="part.target" class="fdn-tool-target" dir="auto">{{ part.target }}</p>
      <p v-if="part.declinedReasonText" class="fdn-tool-reason" dir="auto">{{ part.declinedReasonText }}</p>
      <template v-if="part.argumentsText">
        <div class="fdn-label">{{ strings.arguments }}</div>
        <pre dir="auto">{{ part.argumentsText }}</pre>
        <p v-if="part.argumentsNote" class="fdn-tool-why fdn-tool-args-note" dir="auto">{{ part.argumentsNote }}</p>
      </template>
      <template v-if="part.resultText">
        <div class="fdn-label">{{ strings.result }}</div>
        <pre dir="auto">{{ part.resultText }}</pre>
      </template>
    </div>
  </div>
</template>
