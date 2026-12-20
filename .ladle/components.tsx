// 部品の一覧（Ladle）の、どの部品の下にも敷くもの。色と寸法の変数（console/tokens.css）と、コンソールのページと同じ地と字。
// 大きな画面（パソコン。画面の長い辺が 1200px 以上）では、コンソールと同じく html に den-large を付けて縮めて描く（console/screen.ts）。
import "../console/tokens.css";
import "./parts.css";
import type { GlobalProvider } from "@ladle/react";
import { markLargeScreen } from "../console/screen.ts";

markLargeScreen();

export const Provider: GlobalProvider = ({ children }) => <div className="den-parts">{children}</div>;
