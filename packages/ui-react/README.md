# @fadenstack/ui-react

A chat panel for [Fadenstack](https://fadenstack.com) agents in React: the React skin for the view models of
[`@fadenstack/ui`](https://www.npmjs.com/package/@fadenstack/ui). It follows the page's light or dark scheme, is themed with
CSS variables and speaks the chat's language. [`@fadenstack/ui-vue`](https://www.npmjs.com/package/@fadenstack/ui-vue) is the same panel in Vue.

```bash
npm install @fadenstack/client @fadenstack/agents @fadenstack/ui @fadenstack/ui-web @fadenstack/ui-react
```

```tsx
import { createRoot } from "react-dom/client";
import { FadenstackAgent } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { browserChatServices } from "@fadenstack/ui-web";
import "@fadenstack/ui-web/styles.css"; // the stylesheet every web skin shares

const approvals = new ApprovalBroker();
const agent = FadenstackAgent.createBuilder().useClient(client).useApprovals(approvals).build();

// The browser's clipboard, links, downloads and kept choices; the user picks the language in the panel's settings.
const chat = new AgentChatViewModel(agent, approvals, {
  ...browserChatServices(),
  automaticLanguage: navigator.languages,
  locale: navigator.language,
});
await chat.initialize();
createRoot(document.getElementById("chat")!).render(<ChatPanel chat={chat} />);
```

On a page with other React roots, give the panel's root its own prefix (`createRoot(element, { identifierPrefix:
"fadenstack-agent-" })`): the panel links labels and descriptions to ids from React's `useId()` (the AI notice is the
message field's description), and ids from two roots could otherwise meet, so a screen reader would read the other
root's text.

React and React DOM 18.2 or later are peer dependencies. The package is an ES module with type declarations.

- Documentation: <https://developers.fadenstack.com/sdk/typescript/chat-panel/>
- Source and issues: <https://github.com/fadenstack/fadenstack-sdk-typescript>
- Licence: Apache-2.0 (LICENSE and NOTICE are in the package)

Published by Emagin8 UG (haftungsbeschränkt), Germany. [Impressum](https://fadenstack.com/impressum/)
