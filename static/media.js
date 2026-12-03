export function peer() {
  return new RTCPeerConnection({iceServers: [{urls: "stun:stun.l.google.com:19302"}]});
}

export async function localDescription(connection, description) {
  await connection.setLocalDescription(description);
  if (connection.iceGatheringState !== "complete") {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        connection.removeEventListener("icegatheringstatechange", change);
        resolve();
      };
      const change = () => {
        if (connection.iceGatheringState === "complete") finish();
      };
      const timeout = setTimeout(finish, 4000);
      connection.addEventListener("icegatheringstatechange", change);
    });
  }
  return connection.localDescription.toJSON();
}

export function previewStream(video) {
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext("2d");
  const paint = () => {
    const gradient = ctx.createLinearGradient(0, 0, 960, 540);
    gradient.addColorStop(0, "#10262b");
    gradient.addColorStop(1, "#304a32");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 960, 540);
    ctx.strokeStyle = "#769462";
    ctx.lineWidth = 2;
    ctx.strokeRect(45, 45, 870, 450);
    ctx.fillStyle = "#dcfa96";
    ctx.font = "700 30px sans-serif";
    ctx.fillText("◉  ЭФИРНАЯ", 78, 118);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 54px sans-serif";
    ctx.fillText("Тестовый сигнал", 78, 253);
    ctx.font = "25px sans-serif";
    ctx.fillText("Источник: браузер студии", 80, 310);
    ctx.font = "36px monospace";
    ctx.fillText(new Date().toLocaleTimeString("ru-RU"), 80, 432);
  };
  paint();
  const timer = setInterval(paint, 250);
  const stream = canvas.captureStream(12);
  return {stream, dispose: () => clearInterval(timer)};
}
