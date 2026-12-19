import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
	alias: {
		"@inneranimalmedia/agentsam-sdk/models/inventory": "../../../src/models/inventory-core.js",
		"@inneranimalmedia/agentsam-sdk/plugins": "../../../src/plugins/index.js",
		"@inneranimalmedia/agentsam-analytics/server": "../../../packages/agentsam-analytics/src/server/index.ts",
		"@inneranimalmedia/financial-analytics/server": "../../../packages/financial-analytics/src/server/index.ts",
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
