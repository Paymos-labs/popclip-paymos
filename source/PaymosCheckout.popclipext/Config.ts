// #popclip
// name: Paymos Checkout
// identifier: io.paymos.popclip.extension.checkout
// description: Open Paymos Checkout invoice links, inspect invoice IDs and currency amounts, or redact Paymos secrets locally.
// keywords: paymos crypto checkout invoice payment usdt usdc usd1 dai xaut redact
// popclipVersion: 6221
// icon: iconify:tabler:qrcode
// app: { name: Paymos, link: https://paymos.io/ }

import {
  CHECKOUT_ACTION_REGEX,
  INSPECT_ACTION_REGEX,
  REDACT_ACTION_REGEX,
  extractCheckoutTarget,
  inspectPaymosSelection,
  redactPaymosSecrets,
} from "./paymos-core.ts";

const extensionOptions = [
  {
    identifier: "checkoutBehavior",
    label: "Checkout Link Action",
    type: "multiple",
    values: ["open", "copy"],
    valueLabels: ["Open in Browser", "Copy Normalized URL"],
    defaultValue: "open",
    description:
      "Default behavior when clicking Open Paymos Checkout. Hold Option (⌥) to toggle between opening and copying.",
  },
  {
    identifier: "showInspect",
    label: "Show Inspect Action",
    type: "boolean",
    icon: "iconify:tabler:receipt",
    defaultValue: true,
    description:
      "Show an offline inspector for Paymos invoice IDs, supported assets, fiat minor units, and networks.",
  },
  {
    identifier: "showRedact",
    label: "Show Redact Secrets Action",
    type: "boolean",
    icon: "iconify:mdi:shield-lock",
    defaultValue: true,
    description:
      "Show a local secret redactor when Paymos API keys, HMAC-SHA256 headers, or X-Webhook-Signature values are selected.",
  },
  {
    identifier: "redactOutput",
    label: "Redacted Text Output",
    type: "multiple",
    values: ["paste", "copy"],
    valueLabels: ["Paste in Place (Copy if Read-Only)", "Always Copy"],
    defaultValue: "paste",
    description:
      "Choose whether Redact Paymos Secrets replaces editable text in place or copies to the clipboard. Hold Option (⌥) to always copy.",
  },
] as const;

type PaymosCheckoutOptions = InferOptions<typeof extensionOptions>;

defineExtension<PaymosCheckoutOptions>({
  options: extensionOptions,
  actions: [
    {
      identifier: "open-checkout",
      title: "Open Paymos Checkout",
      icon: "iconify:tabler:qrcode",
      requirements: ["text"],
      regex: CHECKOUT_ACTION_REGEX,
      async code(input, options) {
        const target = extractCheckoutTarget(input.text);
        if (!target) {
          popclip.showFailure();
          return;
        }

        const preferCopy = options.checkoutBehavior === "copy";
        const shouldCopy = popclip.modifiers.option ? !preferCopy : preferCopy;

        if (shouldCopy) {
          await popclip.copyText(target.checkoutUrl);
          return;
        }

        await popclip.openUrl(target.checkoutUrl, {
          activate: !popclip.modifiers.shift,
          backgroundTab: popclip.modifiers.shift,
        });
      },
    },
    {
      identifier: "inspect-paymos",
      title: "Inspect Paymos",
      icon: "iconify:tabler:receipt",
      requirements: ["text", "option-showInspect=1"],
      regex: INSPECT_ACTION_REGEX,
      async code(input) {
        const inspection = inspectPaymosSelection(input.text);
        if (!inspection) {
          popclip.showFailure();
          return;
        }

        if (popclip.modifiers.option) {
          await popclip.copyText(inspection.summary);
          return;
        }

        popclip.showText(inspection.summary);
      },
    },
    {
      identifier: "redact-secrets",
      title: "Redact Paymos Secrets",
      icon: "iconify:mdi:shield-lock",
      requirements: ["text", "option-showRedact=1"],
      regex: REDACT_ACTION_REGEX,
      async code(input, options, context) {
        const result = redactPaymosSecrets(input.text);
        if (!result.changed) {
          popclip.showFailure();
          return;
        }

        const shouldPaste =
          options.redactOutput === "paste" &&
          context.canPaste &&
          !popclip.modifiers.option;

        if (shouldPaste) {
          await popclip.pasteText(result.text, { restore: true });
          return;
        }

        await popclip.copyText(result.text);
      },
    },
  ],
});
