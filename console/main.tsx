// コンソールの入口。src/panel-bundle.ts の bundleConsole が bun build でまとめ、den が / と /r/<短縮名> で配る。
import "./tokens.css";
import "./base.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-aria-components";
import { dropStaleLayer, go } from "./history.ts";
import { App, PortContext } from "./App.tsx";
import { inApp } from "./app.ts";
import { markLargeScreen } from "./screen.ts";
import { webPort } from "./port.ts";

// 大きな画面の印（den-large）は、幅で分ける値を測る前に付ける（ページの head の script も先に付ける）
markLargeScreen();
// 読み直す前に重ねていたドロワーの層は、描く前に外す（開いた形で始めない）
dropStaleLayer();
// den のアプリの中かは、アプリが開いた最初のページの referrer でしか分からないので、読み直す前に覚えておく
inApp();
const port = webPort();
const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PortContext.Provider value={port}>
      <QueryClientProvider client={client}>
        <RouterProvider navigate={go}>
          <App />
        </RouterProvider>
      </QueryClientProvider>
    </PortContext.Provider>
  </StrictMode>,
);
