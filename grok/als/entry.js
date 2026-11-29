/* The public directory contains only a short-lived classroom origin. */
(function () {
  "use strict";
  const status = document.getElementById("status");
  const retry = document.getElementById("retry");
  const address = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/;
  const requested = new URLSearchParams(location.search).getAll("track");
  const track = requested.length === 1 && ["gaokao", "zhongkao", "ielts"].includes(requested[0]) ? requested[0] : null;
  let pending = false;

  async function connect() {
    if (pending) return;
    pending = true;
    retry.hidden = true;
    status.textContent = "正在连接课堂…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const config = window.QUIZMARIO_CONFIG;
      const response = await fetch(config.SUPABASE_URL + "/rest/v1/rpc/als_student_origin_v1", {
        headers: { apikey: config.SUPABASE_ANON_KEY },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("unavailable");
      const origin = await response.json();
      if (origin === null) {
        status.textContent = "课堂暂未开放。你可以稍后重试，或回到聚光单词继续练习。";
      } else {
        if (typeof origin !== "string" || !address.test(origin) || new URL(origin).origin !== origin)
          throw new Error("invalid classroom origin");
        const classroom = new URL("/", origin);
        classroom.searchParams.set("from", "spotlight");
        if (track) classroom.searchParams.set("track", track);
        location.replace(classroom.href);
        return;
      }
    } catch (_) {
      status.textContent = "暂时无法连接课堂。请检查网络，然后重新连接。";
    } finally {
      clearTimeout(timer);
      pending = false;
    }
    retry.hidden = false;
  }

  retry.addEventListener("click", connect);
  window.addEventListener("online", () => { if (!retry.hidden) connect(); });
  connect();
})();
