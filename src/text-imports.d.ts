// Bun の `with { type: "text" }` で読み込む CSS と SVG。
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "*.svg" {
  const text: string;
  export default text;
}
// `with { type: "text" }` で読み込む rules/ の例の一覧とプロンプト、prompts/ の人格向けの文。
declare module "*.md" {
  const text: string;
  export default text;
}
// `with { type: "file" }` で読み込む console/icons/ のファイル。値はファイルのパス。
declare module "*.png" {
  const path: string;
  export default path;
}
