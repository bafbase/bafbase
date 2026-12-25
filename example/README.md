# BafRecipes — Community Recipe Site (Allrecipes Alternative)

A full community recipe SPA running **100% on the stock `bafbase` binary** — zero custom Baf backend code.

## Stock `bafbase` Features Showcased

- **Single binary serving**: `./bafbase serve --public ./example/public` serves the community app at `/` and the embedded Admin UI at `/_/`.
- **Auth (`users`)**: Sign up / sign in with optional avatar photo (`multipart/form-data` + `?thumb=64x64`), Bearer JWT + automatic refresh tokens.
- **Discovery, Search & Multi-Select Filtering**: Search by title (`title ~ '...'`), filter by cuisine, category, difficulty, and multi-select diet/style tags (`tags = 'quick'`), sort by rating, prep time, or newest.
- **Interactive Recipe Page**:
  - Live **serving-size scaler** (`½×`, `1×`, `2×`, `3×`) scaling structured JSON ingredients.
  - Ingredient prep checkboxes & **step-by-step countdown timers**.
  - Multipart dish photo uploads with on-the-fly cached `?thumb=600x400` and `?thumb=1000x560` thumbnails.
- **Community Star Ratings, Reviews & "I Made It!" Photos (`reviews`)**:
  - 1–5 star ratings enforced by `min: 1, max: 5` and a `UNIQUE (recipe, author)` index.
  - Upload "I Made It!" photos in reviews, displayed in a community photo strip (`?thumb=240x240`).
  - Live updates across all open browsers via `/api/v1/ws`.
- **Private Recipe Box (`saves`)**:
  - Strict row-level access rules (`user = @auth.id`) so every user's saved folders (`Favorites`, `Want to Try`, `Weeknight`, `Holiday`) stay private, hydrated via `expand=recipe`.

## Quick Start (Zero Flags!)

1. Run stock `bafbase` from inside `example/` — it automatically loads `./schema.json`, serves `./public/` at `/`, mounts Admin UI at `/_/`, and prints a one-time Admin setup link to stdout:
   ```sh
   cd example
   ../bafbase serve
   ```
2. *(Optional)* Seed 6 sample recipes, reviews, and demo cooks:
   ```sh
   ./setup.sh http://127.0.0.1:8090
   ```
3. Open `http://127.0.0.1:8090/` for BafRecipes, or click the printed one-time `http://127.0.0.1:8090/_/?setup_token=...` link to create your admin account.
   - Demo cooks (after `setup.sh`): `chef@recipes.local` / `chefpassword123` or `marco@recipes.local` / `marcopassword123`
