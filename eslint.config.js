import { defineConfig } from "eslint/config";
import { createConfig } from "@mutsuntsai/eslint";

export default defineConfig([
	...createConfig({
		ignores: ["{node_modules,dist,.rslib}/**/*", "test/fixtures/**"],
		import: {
			files: ["**/*.ts", "eslint.config.js"],
			project: [
				".",
				"test",
			],
		},
		globals: {
			esm: ["**/*.ts", "./*.js"],
		},
		rstest: ["test/**"],
	}),
]);
