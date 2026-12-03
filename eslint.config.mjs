import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["out/**", "dist/**", "coverage/**", "**/prompt.txt", "**/.env*"]),
  {
    files: ["src/**/*.ts", "webview-ui/src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  prettier,
);
