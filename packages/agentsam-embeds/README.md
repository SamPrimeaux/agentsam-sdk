# AgentSam Storefront Embeds

`@inneranimalmedia/agentsam-embeds` is the canonical catalog and configuration contract for merchant-installable storefront extensions.

It owns each embed's stable key, default configuration, editor field schema, supported surfaces, capabilities, permissions and runtime registration requirements. The Ecommerce CMS consumes the generated `embed-catalog.json`; it does not define a second embed catalog. Provider packages such as Resend do not own storefront UI definitions.

## Current catalog

- Announcement bar and announcement modal
- Contact form and customer billing link
- Inline form and popup form
- Newsletter subscription and newsletter modal
- Store chat
- Growth capture

Every catalog entry has an editor schema. The Theme Studio renders that schema through one configuration editor and resolves dynamic resource fields against the current site: published products for product pickers and active account campaigns for campaign pickers. It does not seed customer data or fixed brand colors.

## Delivery and integrations

Storefront presentation and provider delivery are separate concerns. Newsletter embeds declare the `email.send` capability and delegate delivery to `@inneranimalmedia/agentsam-communications`. Resend is one possible communications provider, not an embed owner. The CMS host is responsible for resolving an authorized account connection and selecting a provider.

The customer identity portal is intentionally not listed as installable yet. `@inneranimalmedia/agentsam-identity` currently provides platform identity flows; a site/account-scoped storefront customer access contract and host adapter must be verified before a merchant can install a private-storefront login gate. The existing customer billing embed is not a substitute for that authentication capability.

## Usage

```js
import { getEmbed, listEmbeds, validateEmbed } from '@inneranimalmedia/agentsam-embeds';

const definition = getEmbed('store_chat');
const catalog = listEmbeds();
const validation = validateEmbed('store_chat', definition.default_config);
```

The package is a contract and catalog, not a separate CMS, editor, communication service or identity database.

### Embed a published AgentSam Form or Help Chat

In **Forms**, select the storefront and open its contact or intake form. Under
**Help chat**, turn it on and write at least one public question and approved
answer. Save the draft and explicitly publish it. Use **Copy form embed** for
the standalone form or **Copy chat embed** for the question-and-answer panel.
Both snippets work on an existing page that permits iframes, including pages
outside the storefront. Reopen the form in Studio to review submissions.

Help Chat reads the question and answer content from the form's existing
site-owned CMS record. It matches questions in the visitor's browser, does not
call an AI or agent runtime, and does not store chats. On a question without an
approved match, visitors can open the same published contact form and decide
whether to send a response. Unpublishing the form also takes down its Help Chat.
This does not activate the separate Online Store Chat inbox component or
provision an AI provider. No per-site chatbot service install is implied.
