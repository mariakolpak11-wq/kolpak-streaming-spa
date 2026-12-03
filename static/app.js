import {peer, localDescription, previewStream} from "./media.js";

const main = document.querySelector("#main");
const nav = document.querySelector("#nav");
const notice = document.querySelector("#notice");
const categories = ["Образование", "Технологии", "События"];
const labels = {planned: "Запланировано", live: "В эфире", ended: "Завершено"};
let user, cleanup, notification, revision = 0;

const escape = value => String(value ?? "").replace(/[&<>"']/g, c =>
  ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
const options = (values, selected) => Object.entries(values).map(([v, t]) =>
  `<option value="${escape(v)}" ${selected === v ? "selected" : ""}>${escape(t)}</option>`).join("");
const categoryOptions = Object.fromEntries(categories.map(value => [value, value]));
const badge = status => `<span class="tag ${escape(status)}">${labels[status]}</span>`;

async function api(path, method = "GET", data = {}) {
  const response = await fetch("/api/" + path, method === "GET" ? {} :
    {method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)});
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function notify(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(notification);
  notification = setTimeout(() => { notice.hidden = true; }, 5000);
}

function bind(selector, event, action) {
  main.querySelector(selector)?.addEventListener(event, async e => {
    try { await action(e); }
    catch (error) { notify(error.message); }
  });
}

function formValues(event) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}

function pager(page, total, path) {
  const pages = Math.ceil(total / 6);
  if (pages <= 1) return "";
  return `<div class="actions pagination">${page > 1 ? `<a class="button" href="${path(page - 1)}">Назад</a>` : ""}
    <span>Страница ${page} из ${pages}</span>
    ${page < pages ? `<a class="button" href="${path(page + 1)}">Далее</a>` : ""}</div>`;
}

async function catalog(params, version) {
  const result = await api("streams?" + params);
  if (version !== revision) return;
  main.innerHTML = `<section class="hero"><h1>Прямые трансляции</h1>
    <p>Смотрите открытые эфиры и проводите собственные встречи, лекции и презентации.</p>
    <a class="button primary" href="#/${user ? "new" : "register"}">Создать эфир</a></section>
    <section><h2>Каталог трансляций</h2><form class="filters">
    <input name="q" aria-label="Поиск" placeholder="Поиск по названию или описанию" value="${escape(params.get("q"))}">
    <select name="category" aria-label="Категория"><option value="">Все категории</option>${options(categoryOptions,params.get("category"))}</select>
    <select name="status" aria-label="Статус"><option value="">Все статусы</option>${options(labels,params.get("status"))}</select>
    <button>Найти</button></form>
    <div class="grid">${result.items.map(item => `<article class="card">${badge(item.status)}
      <p class="sub">${escape(item.category)} · ${escape(item.owner)}</p><h3>${escape(item.title)}</h3>
      <p>${escape(item.description)}</p><a class="button" href="#/watch/${item.id}">Открыть эфир</a></article>`).join("")}</div>
    ${result.items.length ? "" : '<p class="empty">Трансляции по этому запросу не найдены.</p>'}
    ${pager(result.page,result.total,p => { const next = new URLSearchParams(params); next.set("page",p); return "#/?" + next; })}
    </section>`;
  bind("form","submit", e => { location.hash = "#/?" + new URLSearchParams(formValues(e)); });
}

function auth(register) {
  main.innerHTML = `<section class="panel form-panel"><h1>${register ? "Регистрация" : "Вход"}</h1>
    <form>${register ? '<label>Имя<input name="name" autocomplete="name" minlength="2" maxlength="60" required></label>' : ""}
    <label>Электронная почта<input type="email" name="email" autocomplete="email" maxlength="254" required></label>
    <label>Пароль<input type="password" name="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="8" maxlength="128" required></label>
    <button class="primary">${register ? "Зарегистрироваться" : "Войти"}</button></form></section>`;
  bind("form","submit", async e => {
    await api(register ? "register" : "login","POST",formValues(e));
    user = (await api("me")).user;
    location.hash = "#/studio";
    notify(register ? "Аккаунт создан" : "Вход выполнен");
  });
}

async function dashboard(admin, params, version) {
  if (!user || (admin && user.role !== "admin")) throw new Error("Доступ запрещён");
  const route = admin ? "admin" : "studio";
  const result = await api(`streams?scope=${admin ? "all" : "mine"}&page=${encodeURIComponent(params.get("page") || 1)}`);
  if (version !== revision) return;
  main.innerHTML = `<section class="head"><h1>${admin ? "Панель модерации" : "Мои трансляции"}</h1>
    <p class="sub">${escape(user.name)}</p>
    ${admin ? "" : '<a class="button primary" href="#/new">Новый эфир</a>'}</section>
    <section class="list">${result.items.map(item => `<article class="card"><div><h3>${escape(item.title)}</h3>
    ${badge(item.status)} <span class="sub">${escape(admin ? item.owner : item.category)}</span></div>
    <div class="actions"><a class="button" href="#/watch/${item.id}">Открыть</a>
    ${item.owner_id === user.id ? `<a class="button primary" href="#/host/${item.id}">Студия</a>` : ""}
    <a class="button" href="#/edit/${item.id}">Изменить</a>
    ${item.status !== "live" ? `<button class="danger" data-delete="${item.id}">Удалить</button>` :
      admin ? `<button class="danger" data-stop="${item.id}">Завершить</button>` : ""}</div></article>`).join("")}</section>
    ${result.items.length ? "" : '<p class="empty">Здесь появятся созданные трансляции.</p>'}
    ${pager(result.page,result.total,p => `#/${route}?page=${p}`)}`;
  bind(".list","click",async e => {
    const {delete: remove, stop} = e.target.dataset;
    if (remove && confirm("Удалить трансляцию?")) {
      await api("streams/" + remove,"DELETE");
      if (result.items.length === 1 && result.page > 1) location.hash = `#/${route}?page=${result.page - 1}`;
      else await render();
      notify("Трансляция удалена");
    }
    if (stop && confirm("Завершить эфир?")) {
      await api("streams/" + stop + "/live","POST",{action:"stop"});
      await render();
    }
  });
}

async function editor(id, version) {
  if (!user) throw new Error("Войдите, чтобы создать трансляцию");
  const item = id ? await api("streams/" + id) : {};
  if (version !== revision) return;
  if (id && user.id !== item.owner_id && user.role !== "admin") throw new Error("Доступ запрещён");
  main.innerHTML = `<section class="panel form-panel"><h1>${id ? "Изменить эфир" : "Новый эфир"}</h1>
  <form><label>Название<input name="title" value="${escape(item.title)}" minlength="3" maxlength="100" required></label>
  <label>Категория<select name="category">${options(categoryOptions,item.category)}</select></label>
  <label>Описание<textarea name="description" maxlength="500">${escape(item.description)}</textarea></label>
  <div class="actions"><button class="primary">Сохранить</button><a href="#/${user.role === "admin" && id ? "admin" : "studio"}">Отмена</a></div>
  </form></section>`;
  bind("form","submit",async e => {
    await api(id ? "streams/" + id : "streams",id ? "PATCH" : "POST",formValues(e));
    location.hash = "#/" + (user.role === "admin" && id ? "admin" : "studio");
    notify("Трансляция сохранена");
  });
}

function mediaPage(item, isHost) {
  main.innerHTML = `<section class="head"><p class="kicker">${isHost ? "Студия ведущего" : escape(item.category)}</p>
    <h1>${escape(item.title)}</h1><p class="sub">${escape(item.owner)}</p></section>
    <div class="player"><div class="screen"><video autoplay playsinline ${isHost ? "muted" : "controls"}></video>
    <img id="fallback" alt="Кадр прямой трансляции" hidden><p id="media-state" role="status">${isHost ? "Выберите источник для предпросмотра" : labels[item.status]}</p></div>
    <aside class="panel stack"><div id="badge">${badge(item.status)}</div>
    <p>${escape(item.description)}</p>${isHost ? `<label>Источник видео<select id="source">
      <option value="camera">Камера и микрофон</option><option value="screen">Экран</option>
      <option value="demo">Тестовый сигнал</option></select></label>
      <button id="preview">Предпросмотр</button><button id="start" class="primary" disabled>Начать эфир</button>
      <button id="stop" class="danger" disabled>Завершить эфир</button><p id="audience">Зрителей: 0</p>
      <a href="#/watch/${item.id}" target="_blank" rel="noopener">Открыть страницу зрителя ↗</a>` :
      '<button class="primary" id="join">Подключиться к эфиру</button>'}</aside></div>`;
}

function status(message, state) {
  main.querySelector("#media-state").textContent = message;
  if (state) main.querySelector("#badge").innerHTML = badge(state);
}

function loop(task, onError) {
  let active = true;
  let timer;
  async function next() {
    try { await task(); }
    catch (error) { if (active) onError(error); }
    if (active) timer = setTimeout(next, 800);
  }
  timer = setTimeout(next, 0);
  return () => {active = false; clearTimeout(timer);};
}

function host(item, version) {
  mediaPage(item,true);
  const base = `streams/${item.id}/`;
  const video = main.querySelector("video");
  const peers = new Map();
  const controls = Object.fromEntries(["preview","source","start","stop"].map(id => [id,main.querySelector("#"+id)]));
  let media, dispose, stopLoop, stopFrames, key, busy = false, audience = 0;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const context = canvas.getContext("2d");

  function clearMedia() {
    if (media) media.getTracks().forEach(track => track.stop());
    dispose?.();
    media = dispose = undefined;
    video.srcObject = null;
  }

  async function end(send, update = true) {
    stopLoop?.();
    stopFrames?.();
    audience = 0;
    for (const connection of peers.values()) connection.close();
    peers.clear();
    const active = key;
    key = null;
    clearMedia();
    if (update && version === revision) {
      controls.stop.disabled = controls.start.disabled = true;
      controls.preview.disabled = controls.source.disabled = false;
      status(active ? "Эфир завершён" : "Выберите источник для предпросмотра", active ? "ended" : item.status);
      main.querySelector("#audience").textContent = "Зрителей: 0";
    }
    if (active && send) await api(base+"live","POST",{action:"stop"});
  }

  cleanup = () => end(true,false).catch(() => {});
  bind("#preview","click",async () => {
    if (busy) return;
    busy = true;
    controls.start.disabled = true;
    try {
      clearMedia();
      let next;
      if (controls.source.value === "demo") {
        next = previewStream();
      } else {
        const devices = navigator.mediaDevices;
        if (!devices) throw new Error("Для камеры и экрана требуется HTTPS или localhost");
        const stream = controls.source.value === "screen" ?
          await devices.getDisplayMedia({video:true}) : await devices.getUserMedia({video:true,audio:true});
        next = {stream};
      }
      if (version !== revision) {
        next.stream.getTracks().forEach(track => track.stop());
        next.dispose?.();
        return;
      }
      ({stream:media,dispose} = next);
      video.srcObject = media;
      media.getVideoTracks()[0].addEventListener("ended",() => void end(true).catch(error => notify(error.message)));
      controls.start.disabled = false;
      status("Предпросмотр готов");
    } finally { busy = false; }
  });
  bind("#start","click",async () => {
    if (busy || !media) return;
    busy = true;
    controls.start.disabled = true;
    try {
      ({key} = await api(base+"live","POST",{action:"start"}));
      if (version !== revision) { await end(true,false); return; }
      controls.preview.disabled = controls.source.disabled = true;
      controls.stop.disabled = false;
      status("Трансляция идёт", "live");
      stopFrames = loop(async () => {
        if (!key || !audience || video.readyState < 2) return;
        canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
        context.drawImage(video,0,0,canvas.width,canvas.height);
        let frame = canvas.toDataURL("image/jpeg",.55);
        if (frame.length > 80000) frame = canvas.toDataURL("image/jpeg",.25);
        if (frame.length <= 80000) await api(base+"signal","POST",{action:"frame",key,frame});
      }, () => {});
      stopLoop = loop(async () => {
        const result = await api(base+"signal?"+new URLSearchParams({action:"host",key}));
        if (version !== revision || !key) return;
        audience = result.viewers;
        main.querySelector("#audience").textContent = "Зрителей: " + audience;
        void Promise.all(Object.entries(result.messages).map(async ([viewer,message]) => {
          if (message.gone) {
            peers.get(viewer)?.close();
            peers.delete(viewer);
            return;
          }
          if (message.join && !peers.has(viewer)) {
            const connection = peer();
            peers.set(viewer,connection);
            try {
              media.getTracks().forEach(track => connection.addTrack(track,media));
              const sdp = await localDescription(connection,await connection.createOffer());
              if (key) await api(base+"signal","POST",{action:"offer",key,viewer,sdp});
            } catch (error) {
              connection.close();
              peers.delete(viewer);
              if (key) notify(error.message);
            }
          }
          if (message.answer && peers.has(viewer)) await peers.get(viewer).setRemoteDescription(message.answer);
        })).catch(error => notify(error.message));
      },error => { void end(false); notify(error.message); });
    } catch (error) {
      if (version === revision && media) controls.start.disabled = false;
      throw error;
    } finally { busy = false; }
  });
  bind("#stop","click",() => end(true));
}

function watch(item, version) {
  mediaPage(item,false);
  const base = `streams/${item.id}/`;
  const join = main.querySelector("#join");
  const video = main.querySelector("video");
  const image = main.querySelector("#fallback");
  let connection, viewer, stopLoop, fallbackTimer, usingFrames = false;
  function leave() {
    stopLoop?.();
    clearTimeout(fallbackTimer);
    connection?.close();
    connection = undefined;
    video.srcObject = null;
    if (viewer) api(base+"signal","POST",{action:"leave",viewer}).catch(() => {});
    viewer = undefined;
  }
  function failed(error) {
    leave();
    join.disabled = false;
    status(error.message,"ended");
  }
  function fallback() {
    if (!viewer || usingFrames) return;
    usingFrames = true;
    stopLoop?.();
    connection?.close();
    connection = undefined;
    video.hidden = true;
    image.hidden = false;
    status("Получаем видео в реальном времени (кадры без звука)","live");
    stopLoop = loop(async () => {
      const current = viewer;
      const frame = await api(base+"signal?"+new URLSearchParams({action:"frame",viewer:current}));
      if (viewer !== current) return;
      if (frame.frame && image.dataset.frame !== String(frame.frame_id)) {
        image.src = frame.frame;
        image.dataset.frame = frame.frame_id;
      }
    },failed);
  }
  cleanup = leave;
  bind("#join","click",async () => {
    join.disabled = true;
    usingFrames = false;
    video.hidden = false;
    image.hidden = true;
    try {
      ({key:viewer} = await api(base+"signal","POST",{action:"join"}));
      if (version !== revision) { leave(); return; }
      status("Подключаемся к ведущему…","live");
      fallbackTimer = setTimeout(fallback,8000);
      try { connection = peer(); }
      catch { fallback(); return; }
      connection.ontrack = event => {
        video.srcObject = event.streams[0];
        video.play().catch(() => {});
      };
      connection.onconnectionstatechange = () => {
        if (connection?.connectionState === "connected") {
          clearTimeout(fallbackTimer);
          status("Получаем видео в реальном времени","live");
        }
        if (connection?.connectionState === "failed") fallback();
      };
      stopLoop = loop(async () => {
        const {offer} = await api(base+"signal?"+new URLSearchParams({action:"viewer",viewer}));
        if (offer && connection && !connection.remoteDescription) {
          const current = connection;
          try {
            await current.setRemoteDescription(offer);
            const sdp = await localDescription(current,await current.createAnswer());
            if (connection === current) await api(base+"signal","POST",{action:"answer",viewer,sdp});
          } catch {
            if (connection === current) fallback();
          }
        }
      },error => { if (!usingFrames) failed(error); });
    } catch (error) {
      join.disabled = false;
      throw error;
    }
  });
}

async function render() {
  const version = ++revision;
  cleanup?.();
  cleanup = undefined;
  const [path, query] = (location.hash.slice(1) || "/").split("?");
  const [, view, id] = path.split("/");
  const params = new URLSearchParams(query);
  nav.innerHTML = '<a href="#/">Каталог</a>' + (user ?
    '<a href="#/studio">Мои трансляции</a>' + (user.role === "admin" ? '<a href="#/admin">Модерация</a>' : "") +
    '<button id="logout">Выйти</button>' : '<a href="#/login">Войти</a><a href="#/register">Регистрация</a>');
  nav.querySelector("#logout")?.addEventListener("click",async () => {
    try {
      if (cleanup) await cleanup();
      await api("logout","POST");
      user = null;
      if (location.hash === "#/") await render();
      else location.hash = "#/";
    } catch (error) { notify(error.message); }
  });
  try {
    if (!view) await catalog(params,version);
    else if (view === "login" || view === "register") auth(view === "register");
    else if (view === "studio" || view === "admin") await dashboard(view === "admin",params,version);
    else if (view === "new" || view === "edit" && id) await editor(id,version);
    else if (id && (view === "host" || view === "watch")) {
      const item = await api("streams/" + encodeURIComponent(id));
      if (version !== revision) return;
      if (view === "watch") watch(item,version);
      else if (user?.id === item.owner_id) host(item,version);
      else throw new Error("Студия доступна ведущему этого эфира");
    } else throw new Error("Страница не найдена");
  } catch (error) {
    if (version === revision) main.innerHTML = `<section class="panel"><h2>${escape(error.message)}</h2><a href="#/">В каталог</a></section>`;
  }
}

try {
  user = (await api("me")).user;
  window.addEventListener("hashchange",render);
  await render();
} catch (error) { notify(error.message); }
