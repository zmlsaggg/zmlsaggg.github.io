const OWNER = "zmlsaggg";
const ALLOWED_REPOS = new Set([
  "AIMonster", "NyxExtended", "3rad", "vpn", "Randomstream",
  "musicunique", "gtasochi", "aiornot", "Leksika", "casinotest",
  "proxy-search", "gdz-parser", "RHCP", "moba1v1", "state-sandbox",
  "FunBun", "recipe"
]);

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};
const SESSION_PREFIX = "session:";

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

function siteOrigin(env) {
  return String(env.SITE_ORIGIN || "https://zmlsaggg.github.io").replace(/\/$/, "");
}

function corsHeaders(origin, env) {
  const headers = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400"
  };
  if (origin && origin === siteOrigin(env)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  return !origin || origin === siteOrigin(env);
}

function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

function cookie(name, value, maxAge, path) {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=${maxAge}`;
}

function redirect(location, headers = {}) {
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store", ...headers }
  });
}

function authError(env, message) {
  const target = new URL(siteOrigin(env) + "/");
  target.searchParams.set("github_auth_error", message);
  return redirect(target.toString(), {
    "Set-Cookie": cookie("oauth_flow", "", 0, "/auth/callback")
  });
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Base64Url(value) {
  const bytes = new TextEncoder().encode(value);
  return base64Url(await crypto.subtle.digest("SHA-256", bytes));
}

async function exchangeCode(env, code, redirectUri, codeVerifier) {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error || !result.access_token) {
    throw new Error(result.error_description || result.error || "GitHub не выдал access token.");
  }
  return result;
}

async function refreshAccessToken(env, session) {
  if (!session.refreshToken) {
    throw new Error("Сессия GitHub истекла. Подключи аккаунт заново.");
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: session.refreshToken
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error || !result.access_token) {
    throw new Error("Не удалось обновить GitHub-сессию. Подключи аккаунт заново.");
  }

  session.accessToken = result.access_token;
  session.refreshToken = result.refresh_token || session.refreshToken;
  session.expiresAt = result.expires_in
    ? Date.now() + Number(result.expires_in) * 1000 - 120000
    : 0;
  return session;
}

async function readSession(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
  if (!match) return null;

  const key = SESSION_PREFIX + match[1];
  const raw = await env.SESSIONS.get(key);
  if (!raw) return null;

  let session;
  try {
    session = JSON.parse(raw);
  } catch {
    await env.SESSIONS.delete(key);
    return null;
  }

  if (session.expiresAt && session.expiresAt <= Date.now() + 60000) {
    try {
      session = await refreshAccessToken(env, session);
      await env.SESSIONS.put(key, JSON.stringify(session), {
        expirationTtl: sessionTtl(env)
      });
    } catch {
      await env.SESSIONS.delete(key);
      return null;
    }
  }

  return { key, session };
}

function sessionTtl(env) {
  const requested = Number(env.SESSION_TTL_SECONDS);
  return Number.isFinite(requested) && requested >= 600
    ? Math.min(requested, 7776000)
    : 2592000;
}

async function githubRequest(path, token, options = {}) {
  const response = await fetch("https://api.github.com/" + path, {
    method: options.method || "GET",
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "zmlsaggg-portfolio"
    },
    ...(options.body ? { body: JSON.stringify(options.body), headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "zmlsaggg-portfolio",
      "Content-Type": "application/json"
    } } : {})
  });

  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (response.status === 404 && options.allow404) return null;
  if (!response.ok) {
    const error = new Error(payload.message || ("GitHub API вернул " + response.status));
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function performAction(action, repo, session) {
  const fullName = OWNER + "/" + repo;
  const encoded = encodeURIComponent(repo);
  const token = session.accessToken;

  if (action === "star") {
    await githubRequest("user/starred/" + OWNER + "/" + encoded, token, { method: "PUT" });
    return { action, ok: true, message: "Звезда поставлена" };
  }

  if (action === "watch") {
    await githubRequest("repos/" + OWNER + "/" + encoded + "/subscription", token, {
      method: "PUT",
      body: { subscribed: true, ignored: false }
    });
    return { action, ok: true, message: "Подписка на обновления включена" };
  }

  if (action === "fork") {
    if (session.user.login.toLowerCase() === OWNER.toLowerCase()) {
      return { action, ok: true, skipped: true, message: "Это твой исходный репозиторий — создавать fork не нужно" };
    }

    const existing = await githubRequest(
      "repos/" + encodeURIComponent(session.user.login) + "/" + encoded,
      token,
      { allow404: true }
    );

    if (existing) {
      if (existing.fork && existing.parent?.full_name?.toLowerCase() === fullName.toLowerCase()) {
        return { action, ok: true, skipped: true, message: "Fork уже существует" };
      }
      return { action, ok: false, message: "В твоём аккаунте уже есть репозиторий с таким именем" };
    }

    await githubRequest("repos/" + OWNER + "/" + encoded + "/forks", token, {
      method: "POST",
      body: {}
    });
    return { action, ok: true, message: "GitHub создаёт fork в твоём аккаунте" };
  }

  return { action, ok: false, message: "Неизвестное действие" };
}

async function startLogin(request, env) {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSIONS) {
    return json({ error: "OAuth backend ещё не настроен. Заполни Client ID, secret и KV binding." }, 503);
  }

  const state = randomToken(32);
  const verifier = randomToken(48);
  const challenge = await sha256Base64Url(verifier);
  const callback = new URL("/auth/callback", new URL(request.url).origin).toString();

  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("scope", "public_repo notifications offline_access");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");

  return redirect(authorize.toString(), {
    "Set-Cookie": cookie("oauth_flow", state + "." + verifier, 600, "/auth/callback")
  });
}

async function finishLogin(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const flow = getCookie(request, "oauth_flow");
  const [expectedState, verifier] = flow.split(".");

  if (!code || !returnedState || !expectedState || !verifier ||
      !constantTimeEqual(returnedState, expectedState)) {
    return authError(env, "Проверка OAuth state не прошла. Попробуй войти ещё раз.");
  }

  const callback = new URL("/auth/callback", url.origin).toString();
  try {
    const tokenData = await exchangeCode(env, code, callback, verifier);
    const grantedScopes = String(tokenData.scope || "").split(/[ ,]+/).filter(Boolean);
    if (!grantedScopes.includes("public_repo") || !grantedScopes.includes("notifications")) {
      return authError(env, "Нужно разрешить public_repo и notifications.");
    }

    const user = await githubRequest("user", tokenData.access_token);
    const sessionId = randomToken(32);
    const session = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || "",
      expiresAt: tokenData.expires_in
        ? Date.now() + Number(tokenData.expires_in) * 1000 - 120000
        : 0,
      user: {
        login: user.login,
        avatarUrl: user.avatar_url || ""
      },
      createdAt: Date.now()
    };

    await env.SESSIONS.put(SESSION_PREFIX + sessionId, JSON.stringify(session), {
      expirationTtl: sessionTtl(env)
    });

    const destination = new URL(siteOrigin(env) + "/");
    destination.hash = "github_auth=" + sessionId;
    return redirect(destination.toString(), {
      "Set-Cookie": cookie("oauth_flow", "", 0, "/auth/callback")
    });
  } catch (error) {
    return authError(env, error.message || "Не удалось завершить авторизацию GitHub.");
  }
}

async function apiMe(request, env) {
  const result = await readSession(request, env);
  if (!result) return json({ authenticated: false }, 401);
  return json({
    authenticated: true,
    user: result.session.user
  });
}

async function apiActions(request, env) {
  const result = await readSession(request, env);
  if (!result) return json({ error: "GitHub-сессия истекла. Подключи аккаунт заново." }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Некорректный JSON." }, 400);
  }

  const repo = String(body.repo || "");
  const action = String(body.action || "");
  if (!ALLOWED_REPOS.has(repo)) return json({ error: "Этот репозиторий не входит в каталог портфолио." }, 400);
  const actions = action === "all" ? ["star", "watch", "fork"] : [action];
  if (!actions.every(item => ["star", "watch", "fork"].includes(item))) {
    return json({ error: "Недопустимое действие." }, 400);
  }

  const results = [];
  for (const item of actions) {
    try {
      results.push(await performAction(item, repo, result.session));
    } catch (error) {
      if (error.status === 401) {
        await env.SESSIONS.delete(result.key);
        return json({ error: "GitHub-авторизация истекла. Подключи аккаунт заново." }, 401);
      }
      results.push({ action: item, ok: false, message: error.message || "Не удалось выполнить действие" });
    }
  }

  return json({
    user: result.session.user,
    results,
    successCount: results.filter(item => item.ok && !item.skipped).length
  });
}

async function apiLogout(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
  if (match) await env.SESSIONS.delete(SESSION_PREFIX + match[1]);
  return json({ ok: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") {
      if (!isAllowedOrigin(request, env)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (url.pathname === "/health" && request.method === "GET") {
        return json({ ok: true, service: "portfolio-github-oauth" });
      }

      if (url.pathname === "/auth/login" && request.method === "GET") {
        return startLogin(request, env);
      }

      if (url.pathname === "/auth/callback" && request.method === "GET") {
        return finishLogin(request, env);
      }

      if (!isAllowedOrigin(request, env)) return json({ error: "Origin is not allowed." }, 403, cors);

      if (url.pathname === "/api/me" && request.method === "GET") {
        return apiMe(request, env).then(response => withHeaders(response, cors));
      }

      if (url.pathname === "/api/actions" && request.method === "POST") {
        return apiActions(request, env).then(response => withHeaders(response, cors));
      }

      if (url.pathname === "/api/logout" && request.method === "POST") {
        return apiLogout(request, env).then(response => withHeaders(response, cors));
      }

      return json({ error: "Not found." }, 404, cors);
    } catch (error) {
      return json({ error: error.message || "Internal server error." }, 500, cors);
    }
  }
};

function withHeaders(response, extra) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
