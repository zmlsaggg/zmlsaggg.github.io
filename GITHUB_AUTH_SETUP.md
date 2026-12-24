# GitHub login backend for the portfolio

The portfolio stays on GitHub Pages. GitHub OAuth is handled by a small Cloudflare Worker; GitHub access tokens and the OAuth client secret never go to the browser. Cloudflare KV stores short-lived opaque sessions.

## 1. Create a KV namespace

Install Node.js, then in the repository root run:

```bash
npx wrangler login
npx wrangler kv namespace create SESSIONS
```

Copy the namespace ID printed by Wrangler into `wrangler.toml`, replacing:

```toml
id = "REPLACE_WITH_CLOUDFLARE_KV_NAMESPACE_ID"
```

## 2. First Worker deployment

The OAuth Client ID is not known yet. It is safe to deploy the Worker once with the placeholder value in `wrangler.toml`:

```bash
npx wrangler deploy
```

Cloudflare prints the Worker URL. It will look like:

```
https://zmlsaggg-portfolio-github-auth.<your-subdomain>.workers.dev
```

Keep this URL. The callback address is the same URL with `/auth/callback` appended.

## 3. Create a GitHub OAuth App

Open [GitHub Developer settings → OAuth Apps](https://github.com/settings/developers) and register a new OAuth App.

Use:

- **Application name:** zmlsaggg Portfolio
- **Homepage URL:** `https://zmlsaggg.github.io/`
- **Authorization callback URL:** `https://YOUR-WORKER-URL.workers.dev/auth/callback`

Replace the example callback with the exact URL Cloudflare gave you. The callback must match exactly.

Copy the OAuth App **Client ID**. Put it in `wrangler.toml`:

```toml
GITHUB_CLIENT_ID = "YOUR_CLIENT_ID"
```

Then add the Client Secret as a Cloudflare secret (do not put it in Git):

```bash
npx wrangler secret put GITHUB_CLIENT_SECRET
```

Paste the Client Secret into the terminal prompt.

The app requests these scopes only:

- `public_repo` — star public repositories and create public forks.
- `notifications` — enable or disable repository watching.
- `offline_access` — lets the backend refresh expiring OAuth sessions without asking the visitor to sign in again each time.

GitHub displays the requested permissions on its authorization screen. The OAuth flow uses state validation and PKCE. The Client Secret and GitHub access/refresh tokens stay on the Worker.

## 4. Set the Worker URL on the website

Edit `auth-config.js`:

```js
window.PORTFOLIO_AUTH_API = "https://YOUR-WORKER-URL.workers.dev";
```

Do not add a trailing slash. This URL is public and is not a secret.

## 5. Deploy the finished Worker and publish the site

After updating the Client ID and KV namespace ID:

```bash
npx wrangler deploy
```

Commit and push `auth-config.js` to `main`. GitHub Pages deploys the static site automatically.

Check the backend:

```
https://YOUR-WORKER-URL.workers.dev/health
```

It should return:

```json
{"ok":true,"service":"portfolio-github-oauth"}
```

## How visitors use it

A visitor chooses Star, Fork, Watch, or the combined heart button on a project card. On first use they are sent to GitHub's own authorization page. After approving the app, they return to the portfolio and the selected action runs automatically. Later actions use the session in the current browser tab.

The Worker only accepts repository names from the portfolio's allowlist and only performs Star, Fork, and Watch operations. It does not expose a general-purpose GitHub API proxy.

To disconnect, the visitor can use the logout control in the support dialog. To revoke the app's GitHub access entirely, they can remove it from [GitHub → Settings → Applications](https://github.com/settings/applications).

## Important

- Never commit `GITHUB_CLIENT_SECRET`, OAuth access tokens, or refresh tokens.
- The KV namespace ID and OAuth Client ID are identifiers, not secrets.
- The OAuth access token is stored server-side in Cloudflare KV. The browser receives only a random session identifier.
- The Worker has an explicit allowlist of public portfolio repositories. Update `ALLOWED_REPOS` in `backend/worker.js` when adding a new project card.
- OAuth Apps use broad named scopes. If you later want per-repository granular permissions, consider migrating to a GitHub App.
