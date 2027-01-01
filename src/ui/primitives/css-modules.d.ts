// CSS Modules 与纯 CSS 的模块声明（Vite 运行时由打包器提供；tsconfig 未启用 vite/client 类型）。
declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

declare module "*.css";
