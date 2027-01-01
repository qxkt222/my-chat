import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

// 待接线清单（与 tsconfig.json exclude 同步）：W3-0 保留搬迁、但尚未接上新宿主/新内核的旧壳遗留。
// 对应 owner 完成接线后，从这里与 tsconfig.json exclude 同时移除。
const PENDING_REWIRE = [
  "src/lib/emotion.ts",
  "src/lib/summarize.ts",
  "src/lib/baseline.ts",
  "src/lib/budget-warning.ts",
  "src/lib/category-shell.ts",
  "src/lib/model-picker.ts",
  "src/lib/ocr.ts",
  "src/lib/perf.ts",
  "src/lib/plugin-mode.ts",
  "src/lib/reports.ts",
  "src/lib/updater.ts",
];

export default [
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "src-tauri/**",
      "sidecar/**",
      "node_modules/**",
      ...PENDING_REWIRE,
    ],
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: "module",
        // type-aware lint:strict-type-checked 需要 project 服务(traverser 用 tsconfig)
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
      "react-hooks": reactHooks,
    },
    // 健康度加固(疑点五回应):recommended 升级为 strict-type-checked(type-aware,
    // 54 条新规则:no-unsafe-*/no-floating-promises/no-misused-promises 等),
    // 用 warn 级别避免过度阻断,但所有问题都会被如实暴露
    rules: {
      ...tseslint.configs["flat/strict-type-checked"].rules,
      // 项目实际策略:取消与工程风格冲突或噪音过大的规则
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-empty-object-type": "warn",
      // catch 的 unknown 错误对象转字符串拼接是惯用做法(本规则对 unknown 报噪,
      // 项目大量错误信息场景,收益低于噪音 → 关)
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/no-unsafe-assignment": "off", // invoke 层返回 any,DTO 已类型化
      // 这两条恢复为 warn：`any` 已归零（探针实测 0 处），回归成本低，
      // 而它们正是「IPC 层悄悄漏进一个 any」的唯一警报器
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-call": "warn",
      "no-console": "off",
      ...reactHooks.configs.recommended.rules,
    },
  },
  // 测试夹具（tests/fixtures/**，W4-C/W8-H）：样例插件/夹具构建脚本，不是产品源码，不套 TS 规则；
  // 仅做语法解析（ESLint 10 对「显式传入但被全忽略」的路径直接报错，故用空规则块而非 ignores）。
  {
    files: ["tests/fixtures/**/*.{js,mjs}"],
    rules: {},
  },
  // ── tests/** 的 TS 测试（W8-H：tests/plugins/**）：沿用 src 的 TS 规则集（不放宽）──
  // tests/ 不在根 tsconfig.json 的 include 内（tsconfig 归 W3-0，未改），故用 typescript-eslint
  // 的 allowDefaultProject 把 tests/plugins/*.{ts,tsx} 作为默认项目解析（仍走 type-aware 规则）。
  // fixtures（tests/fixtures/**）是测试夹具/构建脚本，不属于产品源码，不纳入 lint（忽略）。
  {
    files: ["tests/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: "module",
        projectService: {
          allowDefaultProject: ["tests/plugins/*.ts", "tests/plugins/*.tsx"],
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 16,
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
      "react-hooks": reactHooks,
    },
    rules: {
      ...tseslint.configs["flat/strict-type-checked"].rules,
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-empty-object-type": "warn",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-call": "warn",
      "no-console": "off",
      ...reactHooks.configs.recommended.rules,
    },
  },
  // ── FREEZE §10.2 / §12.9：新壳代码（src/panels、src/shell、src/ui）禁字面颜色/字号 ──
  // 一律使用 token（--dsw-alias-* / --mc-* / --dsw-static-*）或 primitives 组件；
  // 颜色/字号 token 的落库位置：src/styles/dsw/**、src/styles/mc-theme.css、legacy-tokens.css。
  // 只约束生产代码（测试里为断言主题/对比度可出现字面量）；CSS 文件不在 ESLint 范围内。
  // 只依赖 ESLint 内置 no-restricted-syntax（不新增任何 npm 依赖）。
  {
    files: ["src/panels/**/*.{ts,tsx}", "src/shell/**/*.{ts,tsx}", "src/ui/**/*.{ts,tsx}"],
    ignores: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // #rgb / #rrggbb / #rrggbbaa（含模板字符串与 Tailwind 任意值 text-[#fff]）
          selector:
            "Literal[value=/#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?(?![0-9a-fA-F])/]",
          message: "禁字面颜色：使用 --dsw-alias-* / --mc-* token（FREEZE §12.9）",
        },
        {
          selector: "TemplateElement[value.raw=/#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?(?![0-9a-fA-F])/]",
          message: "禁字面颜色：使用 --dsw-alias-* / --mc-* token（FREEZE §12.9）",
        },
        {
          // rgb()/rgba()/hsl()/hsla() 字面量（对象属性字符串、CSS-in-JS 字符串、模板字符串）
          selector:
            "Literal[value=/(?:[rR][gG][bB][aA]?|[hH][sS][lL][aA]?)\\s*\\(/]",
          message: "禁字面颜色：使用 --dsw-alias-* / --mc-* token（FREEZE §12.9）",
        },
        {
          selector:
            "TemplateElement[value.raw=/(?:[rR][gG][bB][aA]?|[hH][sS][lL][aA]?)\\s*\\(/]",
          message: "禁字面颜色：使用 --dsw-alias-* / --mc-* token（FREEZE §12.9）",
        },
        {
          // style 对象里的具名颜色：{ color: "red" }（var(--…)/inherit/currentColor/transparent 放行）
          selector:
            'Property[key.name=/^(?:color|background|backgroundColor|borderColor|borderTopColor|borderRightColor|borderBottomColor|borderLeftColor|outlineColor|fill|stroke|accentColor|caretColor|textDecorationColor)$/][value.type="Literal"][value.value=/^(?:red|blue|green|white|black|gray|grey|orange|yellow|purple|pink|brown|cyan|magenta|lime|navy|teal|silver|maroon|olive|aqua|fuchsia|gold|indigo|violet)$/]',
          message: "禁字面颜色：使用 --dsw-alias-* / --mc-* token（FREEZE §12.9）",
        },
        {
          // 字号：{ fontSize: 14 } / { fontSize: "12px" } / { "font-size": "1rem" }
          selector:
            'Property[key.name=/^(?:fontSize|font-size)$/][value.type="Literal"][value.value=/^\\s*\\d/]',
          message: "禁字面字号：使用字号 token（--dsw-* / --mc-*，FREEZE §12.9）",
        },
        {
          selector: "Literal[value=/\\bfont-size\\s*:/]",
          message: "禁字面字号：使用字号 token（--dsw-* / --mc-*，FREEZE §12.9）",
        },
        {
          selector: "TemplateElement[value.raw=/\\bfont-size\\s*:/]",
          message: "禁字面字号：使用字号 token（--dsw-* / --mc-*，FREEZE §12.9）",
        },
        {
          // Tailwind 任意字号类：text-[14px] / text-[1rem]
          selector: "Literal[value=/\\btext-\\[\\s*\\d/]",
          message: "禁字面字号：使用字号 token（--dsw-* / --mc-*，FREEZE §12.9）",
        },
      ],
    },
  },
];
