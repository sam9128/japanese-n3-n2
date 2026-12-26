import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Until Drive is linked the records exist only in this browser: ask that they are not
// cleared when the device runs short of space.
void navigator.storage?.persist?.();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", async () => {
    const registration = await navigator.serviceWorker.register("./sw.js");
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      const isUpdate = navigator.serviceWorker.controller; // nothing is in charge yet on a first visit
      worker?.addEventListener("statechange", () => {
        // Not at "installed": a page loading while the old worker is being replaced can lose
        // its requests and never finish.
        if (worker.state === "activated" && isUpdate && confirm("日語階梯已有更新，現在重新載入嗎？")) location.reload();
      });
    });
  });
}
