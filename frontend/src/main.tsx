import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// /video is the standalone promo video; it does not load the workspace.
const PromoVideo = lazy(() => import("./video/PromoVideo"));
const isVideo = location.pathname.replace(/\/+$/, "") === "/video";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isVideo ? (
      <Suspense fallback={null}>
        <PromoVideo />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
