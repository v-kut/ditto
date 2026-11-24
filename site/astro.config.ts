import preact from "@astrojs/preact";
import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";

export default defineConfig({
	site: "https://ditto.vkut.me",
	output: "static",
	trailingSlash: "always",
	compressHTML: "jsx",
	vite: {
		build: { assetsInlineLimit: 0 }
	},
	integrations: [
		preact(),
		sitemap({
			namespaces: {
				news: false,
				xhtml: false,
				video: false,
				image: false
			}
		})
	]
});
