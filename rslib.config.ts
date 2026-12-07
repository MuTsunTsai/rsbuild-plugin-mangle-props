import { defineConfig } from "@rslib/core";

export default defineConfig({
	lib: [
		{
			format: "esm",
			syntax: "es2024",
			dts: true,
			// The loader must be a separate file,
			// so that Rspack can load it by path.
			bundle: false,
		},
	],
	source: {
		entry: {
			index: ["./src/**/*.ts"],
		},
	},
	output: {
		target: "node",
	},
});
