// Vite `?raw` 文本导入的模块声明（tsconfig 未启用 vite/client 类型；运行时由 Vite/vitest 提供）。
// 用途：设置→关于 懒加载 THIRD_PARTY_NOTICES.txt 全文（与安装包内文件同源）。
declare module "*.txt?raw" {
  const content: string;
  export default content;
}
