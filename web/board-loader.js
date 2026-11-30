window.EXCALIDRAW_ASSET_PATH = document.body.dataset.assets;
import("./board.js").catch(() => {
  document.getElementById("board-app").textContent =
    "白板未能加载，请重新打开页面。";
});
