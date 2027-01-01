import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
	alias: {
		"@inneranimalmedia/agentsam-sdk/models/inventory": "../../../src/models/inventory-core.js",
		"@inneranimalmedia/agentsam-sdk/plugins": "../../../src/plugins/index.js",
		"@inneranimalmedia/agentsam-analytics/server": "../../../packages/agentsam-analytics/src/server/index.ts",
		"@inneranimalmedia/agentsam-connector-cloudflare/families/basin": "../../../packages/connectors/cfoa/src/families/basin.js",
		"@inneranimalmedia/financial-analytics/server": "../../../packages/financial-analytics/src/server/index.ts",
		"@inneranimalmedia/agentsam-payments/commerce": "../../../packages/agentsam-payments/src/commerce/index.ts",
		"@inneranimalmedia/agentsam-payments": "../../../packages/agentsam-payments/src/index.ts",
	},
	rules: [
		{
			type: "Text",
			globs: [
				"**/*.sh",
			],
			fallthrough: true,
		},
	],
	assetsDirectory: "../.output/public",
});
