# Running your own board server

By default the plugin publishes boards to the public server at `review-board.pro100coder.dev`. Run your own when your screenshots must not leave your account, when you need more than the public limits, or when you want your own domain. It is one Cloudflare Worker with an R2 bucket and two Durable Objects, and a personal or team server fits Cloudflare's free tier.

All commands run in the plugin's container from a clone of this repo. On the host you need Docker, `git` and `openssl`.

## 1. Cloudflare account and token

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) and enable R2 (Storage & databases → R2). Cloudflare may ask for a payment method; usage within the free tier costs nothing.
2. Create an API token (My Profile → API Tokens) from the **Edit Cloudflare Workers** template. It covers Workers, Durable Objects, R2 and routes on your zones.
3. Copy your Account ID from the dashboard's Workers & Pages overview.

## 2. Deploy

```sh
git clone https://github.com/pro100coder/review-board && cd review-board
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>

docker compose run --rm board npx wrangler r2 bucket create review-board
docker compose run --rm board npx wrangler deploy --config worker/wrangler.jsonc

# The admin token: keep it, the plugin needs it in step 3.
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | docker compose run --rm -T board npx wrangler secret put API_TOKEN --config worker/wrangler.jsonc
echo "$TOKEN"
```

`deploy` prints the server's address, `https://review-board.<your-subdomain>.workers.dev`.

**Your own domain.** The domain has to be a zone in the same Cloudflare account. Add it at deploy time:

```sh
docker compose run --rm board npx wrangler deploy --config worker/wrangler.jsonc --domain boards.example.com
```

To serve it only on that domain, set `"workers_dev": false` in `worker/wrangler.jsonc`.

## 3. Point the plugin at it

On every machine that publishes boards, create `~/.config/review-board/env`:

```sh
REVIEW_BOARD_URL=https://review-board.<your-subdomain>.workers.dev
REVIEW_BOARD_TOKEN=<the admin token from step 2>
```

With the token, your boards skip the hourly limit. Without it, the plugin publishes like any public user.

## 4. Live HTML cards (optional)

HTML cards are uploaded only by a user who signed in with GitHub (`bin/review-board login`), and your server needs its own GitHub OAuth App for that. Without one, HTML is off: uploads get 501 and the plugin sends HTML cards as screenshots.

1. Register an OAuth App (GitHub → Settings → Developer settings → OAuth Apps → New OAuth App). Any homepage and callback URL will do; the device flow uses neither. Tick **Enable Device Flow**. No client secret is needed.
2. Put its Client ID into `GITHUB_CLIENT_ID` in `vars` in `worker/wrangler.jsonc` (the file holds the public server's id; replace it), or pass `--var GITHUB_CLIENT_ID:<id>` at every deploy, and deploy.
3. On each machine: `bin/review-board login`. It reads the Client ID from your server (`REVIEW_BOARD_URL`), so nothing else is configured.

## Settings

Set them in `vars` in `worker/wrangler.jsonc`, or per deploy with `--var NAME:value`, which wins over the file. A deploy without `--keep-vars` resets vars to what the file and the `--var` flags say.

| Var | Default | Meaning |
|---|---|---|
| `PUBLIC_UPLOADS` | `true` | `false` makes a private server: only `API_TOKEN` creates boards. Existing boards keep working |
| `CREATE_LIMIT_PER_HOUR` | `20` | new boards per client IP per hour; the admin token skips it |
| `BOARD_MAX_IMAGES` | `200` | images per board |
| `BOARD_MAX_MB` | `25` | megabytes of images and HTML per board (an HTML file is at most 256 KB) |
| `GITHUB_CLIENT_ID` | the public server's app | the GitHub OAuth App for `login`; empty turns live HTML cards off |
| `RETENTION_DAYS` | `90` | days a board, its images and votes are kept after its last build |

A private team server, for example:

```sh
docker compose run --rm board npx wrangler deploy --config worker/wrangler.jsonc --var PUBLIC_UPLOADS:false
```

Give each teammate the same `REVIEW_BOARD_URL` and `REVIEW_BOARD_TOKEN`.

## Moderation

Every call takes `Authorization: Bearer <API_TOKEN>`.

```sh
# Delete a board now: its page, images and votes. The id is the UUID in its link.
curl -X DELETE -H "Authorization: Bearer $TOKEN" https://<server>/api/admin/boards/<board id>

# Stop board uploads from an address, and allow them again.
curl -X PUT    -H "Authorization: Bearer $TOKEN" https://<server>/api/admin/bans/<ip>
curl -X DELETE -H "Authorization: Bearer $TOKEN" https://<server>/api/admin/bans/<ip>
```

Worker logs are in the dashboard (Workers & Pages → review-board → Logs). Observability is on in `wrangler.jsonc`.

## Update

```sh
git pull
docker compose run --rm board npx wrangler deploy --config worker/wrangler.jsonc
```

The page template ships with the Worker, so board UI changes reach your boards only after this deploy. The `API_TOKEN` secret survives deploys.

## Deploy from a fork with GitHub Actions

`.github/workflows/ci.yml` releases every green push to `main` and deploys it after approval in the `production` environment. In your fork, create that environment (Settings → Environments) with:
- secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`;
- optionally a variable `WORKER_DOMAIN`, your custom domain (the workflow then turns `workers.dev` off).

Add yourself as a required reviewer so that a deploy waits for your click.
