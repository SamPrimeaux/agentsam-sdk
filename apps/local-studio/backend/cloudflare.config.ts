import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	accountId: "ede6590ac0d2fb7daf155b35653457b2",
	worker: {
		name: "agentsam-sdk",
		compatibilityDate: "2026-09-11",
		compatibilityFlags: [
			"nodejs_compat",
			"fetch_redirect_error",
		],
		entrypoint: "worker/index.js",
		workersDev: false,
		observability: {
			enabled: true,
			headSamplingRate: 1,
			redactQueryString: true,
			logs: {
				enabled: true,
				headSamplingRate: 1,
				invocationLogs: true,
				persist: true,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
				persist: true,
			},
		},
		tailConsumers: [{ worker: "inneranimalmedia-tail" }],
		assets: {
			runWorkerFirst: [
				"/auth/reset",
				"/auth/signup",
				"/auth/login",
				"/__agentsam/pwa/manifest.webmanifest",
				"/download/mac",
				"/start",
				"/start/*",
				"/",
				"/home",
				"/home/*",
				"/site/*",
				"/privacy",
				"/privacy/*",
				"/terms",
				"/terms/*",
				"/sitemap",
				"/sitemap/*",
				"/sitemap.xml",
				"/robots.txt",
				"/themes/*",
				"/admin",
				"/admin/*",
				"/public-sites/*",
				"/api/admin/agentsam/*",
				"/api/agent-control/*",
				"/api/sdk/context",
				"/api/widgets",
				"/api/settings/new-tab",
				"/api/settings/github-app",
				"/api/settings/github-app/*",
				"/ecommerce-cms-agentsam/admin/login*",
				"/sites",
				"/samsketch",
				"/samspeaks",
				"/api/samspeaks/*",
				"/projects",
				"/projects/*",
				"/learn",
				"/learn/*",
				"/docs",
				"/docs/*",
				"/packages/sdk/*",
			],
		},
		domains: [
			"agentsam.inneranimalmedia.com",
		],
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
			triggers.queue({
				deadLetterQueue: "agentsam-email-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 5,
				name: "agentsam-email-events",
			}),
		],
		env: {
			// Registered confidential ChatGPT identity client; no inference credentials.
			OPENAI_CLIENT_ID: bindings.text("oaiapp_WwYzsxhP6tteFN44ezhATKX69"),
			OPENAI_REDIRECT_URI: bindings.text("https://agentsam.inneranimalmedia.com/api/oauth/openai/callback"),
			AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.text("246811022042-d8q1rc1oki4uv9qiqjah8lvkffb91crp.apps.googleusercontent.com"),
			GOOGLE_AGENT_DESKTOP_CLIENT_ID: bindings.text("246811022042-eh2s6fnuj9tn1m52stv7656kftipo6f4.apps.googleusercontent.com"),
			GOOGLE_DESKTOP_CLIENT_ID: bindings.text("246811022042-cckq00b5seekpkv0in358jhu42n0b6u9.apps.googleusercontent.com"),
			GITHUB_APP_ID: bindings.text("5151862"),
			GITHUB_CLIENT_ID: bindings.text("Iv23likfrsHDFXHiiXAK"),
			// Standalone OAuth App: identity only. GitHub App credentials remain separate.
			GITHUB_OAUTH_CLIENT_ID: bindings.secret(),
			GITHUB_OAUTH_CLIENT_SECRET: bindings.secret(),
			GITHUB_OAUTH_REDIRECT_URI: bindings.secret(),
			CLOUDFLARE_ACCOUNT_ID: bindings.text("ede6590ac0d2fb7daf155b35653457b2"),
			TERMINAL_OUTPUT_STORAGE_PREFIX: bindings.text("terminal-outputs/"),
			TERMINAL_OUTPUT_RETENTION_DAYS: bindings.text("3"),
			AGENTSAM_NODE_API_URL: bindings.text("https://bhnroxezfejseflxwspb.supabase.co/functions/v1/node-api"),
			DB: bindings.d1({
				name: "inneranimalmedia-business",
				id: "cf87b717-d4e2-4cf8-bab0-a81268e32d49",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "08183bb9d2914e87ac8395d7e4ecff60",
			}),
			AGENTSAM_ACTIVITY: bindings.pipeline({
				streamId: "ed136b38bbf1476395ab8326f75b77a3",
			}),
			WEBSITE_ASSETS: bindings.r2({
				name: "agentsam-os-blueprint-content",
			}),
			CMS_CONTENT: bindings.r2({
				name: "cms",
			}),
			CAD_PROJECT_ASSETS: bindings.r2({
				name: "cad",
			}),
			ARTIFACTS: bindings.r2({
				name: "artifacts",
			}),
			COMMUNICATIONS: bindings.r2({
				name: "agentsam-communications",
			}),
			AGENTSAM_MEMORY_VECTORIZE: bindings.vectorize({
				name: "agentsam-memory-bge-m3-1024",
			}),
			PTY_SERVICE: bindings.vpcService({
				id: "019db639-7c70-7071-8ef3-32ec0392a9ff",
				dev: {
					remote: true,
				},
			}),
			EMAIL: bindings.sendEmail({}),
			EXECOS: bindings.worker({
				worker: "execos",
			}),
			PLUGIN_CATALOG: bindings.worker({
				worker: "agentsam-plugin-mcp",
			}),
			ASRUST: bindings.worker({
				worker: "asrust",
			}),
			// No SANDBOX service binding: Sam declined a new sandbox Worker.
			// Hosted sandbox terminals use the existing EXECOS binding;
			// discovered Cloudflare container apps stay registered/visible.
			CANVAS_WORKFLOW: bindings.workflow({
				name: "agentsam-canvas-workflows",
				// Keep the explicit binding for existing workflow dispatchers; the
				// exported class below preserves the existing Workflow identity.
				worker: "agentsam-sdk",
				exportName: "CanvasWorkflow",
			}),
			ONBOARDING_WORKFLOW: bindings.workflow({
				name: "agentsam-onboarding",
				worker: "agentsam-sdk",
				exportName: "OnboardingWorkflow",
			}),
			AGENTSAM_WAI: bindings.ai({}),
			CF_VERSION_METADATA: bindings.versionMetadata(),
			LOADER: bindings.workerLoader(),
			ASSETS: bindings.assets(),
		},
		exports: {
			CanvasWorkflow: exports.workflow({
				name: "agentsam-canvas-workflows",
			}),
			OnboardingWorkflow: exports.workflow({
				name: "agentsam-onboarding",
			}),
		},
	},
});
