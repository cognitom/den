// bun build が読む CSS の型。CSS Modules（*.module.css）はクラスの名前の表、ほかの CSS は読み込むだけ。
declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}
declare module "*.css";
